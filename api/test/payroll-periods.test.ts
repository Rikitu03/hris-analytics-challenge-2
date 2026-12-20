import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { signToken, type Role } from '../src/lib/auth.js';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  payPeriod: { findMany: vi.fn() },
}));

vi.mock('../src/db.js', () => ({ prisma: db }));

const date = (day: string) => new Date(`${day}T00:00:00Z`); // @db.Date

// Synthetic rows as the database returns them (any order).
const ROWS = [
  { id: 3, startDate: date('2026-02-01'), endDate: date('2026-02-15'), payDate: date('2026-02-20'), status: 'closed' },
  { id: 12, startDate: date('2026-11-16'), endDate: date('2026-11-30'), payDate: date('2026-12-05'), status: 'open' },
  { id: 4, startDate: date('2026-02-16'), endDate: date('2026-02-28'), payDate: date('2026-03-05'), status: 'closed' },
];

const USERS = new Map<number, { role: Role; isActive: boolean; employeeId: number }>([
  [10, { role: 'hr', isActive: true, employeeId: 1 }],
  [11, { role: 'admin', isActive: true, employeeId: 2 }],
  [12, { role: 'employee', isActive: true, employeeId: 7 }],
  [13, { role: 'team_lead', isActive: true, employeeId: 8 }],
  [14, { role: 'hr', isActive: false, employeeId: 9 }],
  [15, { role: 'employee', isActive: true, employeeId: 10 }], // token still says hr
]);

const tokens = {
  hr: signToken({ userId: 10, employeeId: 1, role: 'hr' }),
  admin: signToken({ userId: 11, employeeId: 2, role: 'admin' }),
  employee: signToken({ userId: 12, employeeId: 7, role: 'employee' }),
  teamLead: signToken({ userId: 13, employeeId: 8, role: 'team_lead' }),
  inactiveHr: signToken({ userId: 14, employeeId: 9, role: 'hr' }),
  demotedHr: signToken({ userId: 15, employeeId: 10, role: 'hr' }),
  unknownUser: signToken({ userId: 99, employeeId: 99, role: 'hr' }),
};

let server: Server;
let base: string;

beforeAll(async () => {
  server = createApp().listen(0, '127.0.0.1');
  await new Promise<void>((resolve) => server.once('listening', () => resolve()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
});

beforeEach(() => {
  db.user.findUnique.mockReset().mockImplementation(async ({ where }: { where: { id: number } }) => USERS.get(where.id) ?? null);
  // Honours orderBy like the database would, so the route's ordering is tested.
  db.payPeriod.findMany.mockReset().mockImplementation(async (args: { orderBy?: unknown }) => {
    const order = ([] as Record<string, string>[]).concat((args.orderBy as Record<string, string>[]) ?? []);
    return [...ROWS].sort((a, b) => {
      for (const o of order) {
        const [key, dir] = Object.entries(o)[0] as [keyof (typeof ROWS)[0], string];
        const av = a[key] as Date | number;
        const bv = b[key] as Date | number;
        if (av < bv) return dir === 'desc' ? 1 : -1;
        if (av > bv) return dir === 'desc' ? -1 : 1;
      }
      return 0;
    });
  });
});

const get = (token?: string) => fetch(`${base}/payroll/periods`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

describe('GET /payroll/periods', () => {
  it('returns { data } newest start date first with YYYY-MM-DD dates', async () => {
    const res = await get(tokens.hr);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      data: [
        { id: 12, startDate: '2026-11-16', endDate: '2026-11-30', payDate: '2026-12-05', status: 'open' },
        { id: 4, startDate: '2026-02-16', endDate: '2026-02-28', payDate: '2026-03-05', status: 'closed' },
        { id: 3, startDate: '2026-02-01', endDate: '2026-02-15', payDate: '2026-02-20', status: 'closed' },
      ],
    });
  });

  it('breaks start date ties by id, newest id first', async () => {
    const same = date('2026-05-01');
    const tied = [
      { id: 20, startDate: same, endDate: date('2026-05-15'), payDate: date('2026-05-20'), status: 'open' },
      { id: 21, startDate: same, endDate: date('2026-05-15'), payDate: date('2026-05-20'), status: 'open' },
    ];
    db.payPeriod.findMany.mockReset().mockImplementation(async () => tied);
    const res = await get(tokens.admin);
    expect(db.payPeriod.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ orderBy: [{ startDate: 'desc' }, { id: 'desc' }] }),
    );
    expect(res.status).toBe(200);
  });

  it('runs one query selecting only the five fields', async () => {
    await get(tokens.hr);
    expect(db.payPeriod.findMany).toHaveBeenCalledTimes(1);
    expect(db.payPeriod.findMany).toHaveBeenCalledWith({
      select: { id: true, startDate: true, endDate: true, payDate: true, status: true },
      orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
    });
  });

  it('returns an empty list for an empty table', async () => {
    db.payPeriod.findMany.mockReset().mockResolvedValue([]);
    const res = await get(tokens.hr);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ data: [] });
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it.each(['hr', 'admin'] as const)('allows an active %s user', async (token) => {
    const res = await get(tokens[token]);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it.each(['employee', 'teamLead', 'inactiveHr', 'demotedHr', 'unknownUser'] as const)('returns 403 for %s', async (token) => {
    const res = await get(tokens[token]);
    expect(res.status).toBe(403);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(db.payPeriod.findMany).not.toHaveBeenCalled();
  });

  it('returns 401 before any database lookup without a valid token', async () => {
    for (const token of [undefined, 'not-a-token']) {
      const res = await get(token);
      expect(res.status).toBe(401);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
    }
    expect(db.user.findUnique).not.toHaveBeenCalled();
    expect(db.payPeriod.findMany).not.toHaveBeenCalled();
  });
});
