import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { signToken, type Role } from '../src/lib/auth.js';

const db = vi.hoisted(() => ({
  user: { findUnique: vi.fn() },
  payPeriod: { findUnique: vi.fn() },
  payrollSetting: { findMany: vi.fn() },
  employee: { findMany: vi.fn() },
  attendanceLog: { findMany: vi.fn() },
  overtimeRequest: { findMany: vi.fn() },
  leaveRequest: { findMany: vi.fn() },
  holiday: { findMany: vi.fn() },
}));

vi.mock('../src/db.js', () => ({ prisma: db }));

// ---------------------------------------------------------------------------
// Synthetic fixtures. Period: 1–15 June 2026 (the 1st is a Monday), 12 June is
// a regular holiday. Employee 5 is the worked example from docs/payroll-rules.md.
// ---------------------------------------------------------------------------

const date = (day: string) => new Date(`${day}T00:00:00Z`); // @db.Date
const time = (hms: string) => new Date(`1970-01-01T${hms}Z`); // @db.Time
const manila = (day: string, hm: string) => new Date(`${day}T${hm}:00+08:00`);

const PERIOD = { id: 1, startDate: date('2026-06-01'), endDate: date('2026-06-15'), payDate: date('2026-06-20'), status: 'closed' };
const WORKDAYS = ['01', '02', '03', '04', '05', '08', '09', '10', '11', '12', '15'].map((d) => `2026-06-${d}`);

const dayShiftAssignment = {
  effectiveFrom: date('2025-01-01'),
  effectiveTo: null,
  restDays: [6, 7],
  shift: { startTime: time('09:00:00'), endTime: time('18:00:00'), breakStart: time('13:00:00'), breakMinutes: 60 },
};

const worked = {
  id: 5,
  employeeNo: 'EMP-0002',
  firstName: 'Ana',
  lastName: 'Reyes',
  hireDate: date('2024-03-01'),
  endDate: null,
  monthlySalary: '24000.00',
  shiftAssignments: [dayShiftAssignment],
};
const steady = {
  id: 3,
  employeeNo: 'EMP-0001',
  firstName: 'Ben',
  lastName: 'Cruz',
  hireDate: date('2023-01-09'),
  endDate: null,
  monthlySalary: '20000.00',
  shiftAssignments: [dayShiftAssignment],
};
// Eligible employees with no shift assignment (fail closed with 409).
const UNSCHEDULED_EARLY = { ...steady, id: 8, employeeNo: 'EMP-0004', firstName: 'Cara', lastName: 'Lim', shiftAssignments: [] };
const UNSCHEDULED_LATE = { ...steady, id: 9, employeeNo: 'EMP-0009', firstName: 'Dino', lastName: 'Tan', shiftAssignments: [] };
// Day shift to 7 June, night shift from 9 June, still employed on 8 June: 8 June has no schedule.
const GAPPED = {
  ...steady,
  id: 6,
  employeeNo: 'EMP-0003',
  firstName: 'Eli',
  lastName: 'Go',
  shiftAssignments: [
    { ...dayShiftAssignment, effectiveTo: date('2026-06-07') },
    { ...dayShiftAssignment, effectiveFrom: date('2026-06-09') },
  ],
};
const PERIOD_DAYS = Array.from({ length: 15 }, (_, i) => `2026-06-${String(i + 1).padStart(2, '0')}`);
const MISSING_SHIFT = "Pay can't be calculated until every employee has a shift assignment.";
// Returned out of employee-number order on purpose.
const EMPLOYEES = [worked, steady];

const log = (employeeId: number, day: string, timeIn = '09:00', timeOut = '18:00') => ({
  employeeId,
  shiftDate: date(day),
  timeIn: manila(day, timeIn),
  timeOut: manila(day, timeOut),
});

const LOGS = [
  // Worked example: late 10 min on 2 June, out at 19:00 on 3 June, absent on 4 June, worked the 12 June holiday.
  ...WORKDAYS.filter((d) => d !== '2026-06-04').map((d) =>
    d === '2026-06-02' ? log(5, d, '09:10') : d === '2026-06-03' ? log(5, d, '09:00', '19:00') : log(5, d),
  ),
  // Steady: every workday except the holiday; stayed until 20:00 on 1 June without approved overtime.
  ...WORKDAYS.filter((d) => d !== '2026-06-12').map((d) => (d === '2026-06-01' ? log(3, d, '09:00', '20:00') : log(3, d))),
];

const OVERTIME = [
  { employeeId: 5, shiftDate: date('2026-06-03'), startAt: manila('2026-06-03', '18:00'), endAt: manila('2026-06-03', '19:30'), status: 'approved' },
  { employeeId: 3, shiftDate: date('2026-06-01'), startAt: manila('2026-06-01', '18:00'), endAt: manila('2026-06-01', '20:00'), status: 'cancelled' },
  { employeeId: 3, shiftDate: date('2026-06-01'), startAt: manila('2026-06-01', '18:00'), endAt: manila('2026-06-01', '20:00'), status: 'pending' },
];

const HOLIDAYS = [{ holidayDate: date('2026-06-12'), type: 'regular' }];

const SETTINGS = [
  { key: 'workdays_per_year', value: { days: 261, paid_hours_per_day: 8 } },
  { key: 'sss', value: { rate: 0.05, monthly_salary_cap: 35000 } },
  { key: 'philhealth', value: { rate: 0.025, monthly_salary_floor: 10000, monthly_salary_ceiling: 100000 } },
  { key: 'pagibig', value: { amount_per_period: 100 } },
  {
    key: 'withholding_tax_semi_monthly',
    value: [
      { over: 0, base_tax: 0, rate: 0 },
      { over: 10417, base_tax: 0, rate: 0.15 },
      { over: 16667, base_tax: 937.5, rate: 0.2 },
      { over: 33333, base_tax: 4270.7, rate: 0.25 },
      { over: 83333, base_tax: 16770.7, rate: 0.3 },
      { over: 333333, base_tax: 91770.7, rate: 0.35 },
    ],
  },
  { key: 'overtime_multipliers', value: { regular_day: 1.25, rest_day_or_special_day: 1.69, regular_holiday: 2.6 } },
  { key: 'night_premium', value: { rate: 0.1, from: '22:00', to: '06:00' } },
  { key: 'holiday_premium', value: { regular_holiday: 1, special_day: 0.3 } },
];

/** Users as stored in the DB, by user id. Tokens may claim a different role. */
const USERS = new Map<number, { role: Role; isActive: boolean; employeeId: number }>([
  [10, { role: 'hr', isActive: true, employeeId: 1 }],
  [11, { role: 'admin', isActive: true, employeeId: 2 }],
  [12, { role: 'employee', isActive: true, employeeId: 7 }],
  [13, { role: 'team_lead', isActive: true, employeeId: 8 }],
  [14, { role: 'hr', isActive: false, employeeId: 9 }],
  [15, { role: 'employee', isActive: true, employeeId: 10 }], // token still says hr
  [20, { role: 'employee', isActive: true, employeeId: 5 }],
  [21, { role: 'employee', isActive: false, employeeId: 5 }], // deactivated; token still valid
  [22, { role: 'employee', isActive: true, employeeId: 6 }], // token claims employee 5
]);

const tokens = {
  hr: signToken({ userId: 10, employeeId: 1, role: 'hr' }),
  admin: signToken({ userId: 11, employeeId: 2, role: 'admin' }),
  employee: signToken({ userId: 12, employeeId: 7, role: 'employee' }),
  teamLead: signToken({ userId: 13, employeeId: 8, role: 'team_lead' }),
  inactiveHr: signToken({ userId: 14, employeeId: 9, role: 'hr' }),
  demotedHr: signToken({ userId: 15, employeeId: 10, role: 'hr' }),
  unknownUser: signToken({ userId: 99, employeeId: 99, role: 'hr' }),
  self: signToken({ userId: 20, employeeId: 5, role: 'employee' }),
  deactivatedSelf: signToken({ userId: 21, employeeId: 5, role: 'employee' }),
  mismatchedSelf: signToken({ userId: 22, employeeId: 5, role: 'employee' }),
};

const byEmployee = <T extends { employeeId: number }>(rows: T[]) =>
  vi.fn(async (args: { where?: { employeeId?: number } }) =>
    args.where?.employeeId === undefined ? rows : rows.filter((r) => r.employeeId === args.where!.employeeId),
  );

function resetDb() {
  db.user.findUnique.mockReset().mockImplementation(async ({ where }: { where: { id: number } }) => USERS.get(where.id) ?? null);
  db.payPeriod.findUnique.mockReset().mockImplementation(async ({ where }: { where: { id: number } }) => (where.id === 1 ? PERIOD : null));
  db.payrollSetting.findMany.mockReset().mockResolvedValue(SETTINGS);
  db.employee.findMany
    .mockReset()
    .mockImplementation(async ({ where }: { where: { id?: number } }) =>
      where.id === undefined ? EMPLOYEES : EMPLOYEES.filter((e) => e.id === where.id),
    );
  db.attendanceLog.findMany.mockReset().mockImplementation(byEmployee(LOGS));
  db.overtimeRequest.findMany.mockReset().mockImplementation(byEmployee(OVERTIME));
  db.leaveRequest.findMany.mockReset().mockResolvedValue([]);
  db.holiday.findMany.mockReset().mockResolvedValue(HOLIDAYS);
}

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

beforeEach(resetDb);

const get = (path: string, token?: string) =>
  fetch(`${base}${path}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });

// Expected values worked out by hand from docs/payroll-rules.md, independent of the code.
const WORKED_ROW = {
  employee: { id: 5, employeeNo: 'EMP-0002', firstName: 'Ana', lastName: 'Reyes' },
  hoursWorked: 79.83, // 10 days × 480 min − 10 late = 4,790 min
  lateMinutes: 10,
  undertimeMinutes: 0,
  deductibleMinutes: 10,
  absentDays: 1,
  overtimeMinutes: 60,
  overtimePay: 172.41,
  nightMinutes: 0,
  nightPremium: 0,
  holidayMinutes: 480,
  holidayPay: 1103.45,
  basicPay: 12000,
  lateUndertimeDeduction: 22.99,
  absenceDeduction: 1103.45,
  grossPay: 12149.42,
  sss: 600,
  philhealth: 300,
  pagibig: 100,
  taxablePay: 11149.42,
  withholdingTax: 109.86,
  netPay: 11039.56,
  reviewDays: 0,
};

const STEADY_ROW = {
  employee: { id: 3, employeeNo: 'EMP-0001', firstName: 'Ben', lastName: 'Cruz' },
  hoursWorked: 80, // 10 workdays × 8 h; the holiday off is paid in basic pay
  lateMinutes: 0,
  undertimeMinutes: 0,
  deductibleMinutes: 0,
  absentDays: 0,
  overtimeMinutes: 0, // cancelled and pending requests are not paid
  overtimePay: 0,
  nightMinutes: 0,
  nightPremium: 0,
  holidayMinutes: 0,
  holidayPay: 0,
  basicPay: 10000,
  lateUndertimeDeduction: 0,
  absenceDeduction: 0,
  grossPay: 10000,
  sss: 500,
  philhealth: 250,
  pagibig: 100,
  taxablePay: 9150,
  withholdingTax: 0,
  netPay: 9150,
  reviewDays: 0,
};

// Punches that cross the unpaid break (13:00-14:00). On 2 June this employee is in at 12:00 and out
// at 12:30. Raw late is 09:00-12:00 = 180 min and raw undertime is 12:30-18:00 = 330 min (510 in all,
// more than the 480 paid minutes). Deductible minutes are the paid minutes missed: before
// 12:00 that is 09:00-12:00 = 180, after 12:30 that is 12:30-13:00 + 14:00-18:00 = 30 + 240 = 270.
// 180 + 270 = 450, and the unpaid hour is not charged. Every other workday is a full shift, and the
// 12 June holiday has no log. Salary 24,000: daily rate 24,000 x 12 / 261 = 1,103.448..., per paid
// minute /480, so 450 min = 1,034.4827... = 1,034.48.
const BREAKER = { ...worked, id: 7, employeeNo: 'EMP-0005', firstName: 'Fe', lastName: 'Diaz' };
const BREAKER_LOGS = WORKDAYS.filter((d) => d !== '2026-06-12').map((d) =>
  d === '2026-06-02' ? log(7, d, '12:00', '12:30') : log(7, d),
);
const BREAKER_ROW = {
  employee: { id: 7, employeeNo: 'EMP-0005', firstName: 'Fe', lastName: 'Diaz' },
  hoursWorked: 72.5, // 9 full days x 480 + 30 paid minutes (12:00-12:30) = 4,350 min
  lateMinutes: 180,
  undertimeMinutes: 330,
  deductibleMinutes: 450,
  absentDays: 0,
  overtimeMinutes: 0,
  overtimePay: 0,
  nightMinutes: 0,
  nightPremium: 0,
  holidayMinutes: 0,
  holidayPay: 0,
  basicPay: 12000,
  lateUndertimeDeduction: 1034.48,
  absenceDeduction: 0,
  grossPay: 10965.52,
  sss: 600,
  philhealth: 300,
  pagibig: 100,
  taxablePay: 9965.52, // below the 10,417 bracket, so no tax
  withholdingTax: 0,
  netPay: 9965.52,
  reviewDays: 0,
};

// Approved paid leave on 2 June and a log of 12:00-12:30 that day. Punches are reported as they
// are (late 180, undertime 330, 9 x 480 + 30 = 4,350 paid minutes = 72.5 h), but the leave wins over
// the attendance deduction: deductible 0, no deduction, no absence. The day counts once in reviewDays.
// Gross 12,000 less 1,000 contributions = 11,000 taxable; tax 15% x (11,000 - 10,417) = 87.45.
const LEAVER = { ...worked, id: 31, employeeNo: 'EMP-0006', firstName: 'Gil', lastName: 'Sy' };
const LEAVER_LOGS = WORKDAYS.filter((d) => d !== '2026-06-12').map((d) =>
  d === '2026-06-02' ? log(31, d, '12:00', '12:30') : log(31, d),
);
const LEAVER_LEAVE = [{ employeeId: 31, startDate: date('2026-06-02'), endDate: date('2026-06-02'), leaveType: { isPaid: true } }];
const LEAVER_ROW = {
  employee: { id: 31, employeeNo: 'EMP-0006', firstName: 'Gil', lastName: 'Sy' },
  hoursWorked: 72.5,
  lateMinutes: 180,
  undertimeMinutes: 330,
  deductibleMinutes: 0,
  absentDays: 0,
  overtimeMinutes: 0,
  overtimePay: 0,
  nightMinutes: 0,
  nightPremium: 0,
  holidayMinutes: 0,
  holidayPay: 0,
  basicPay: 12000,
  lateUndertimeDeduction: 0,
  absenceDeduction: 0,
  grossPay: 12000,
  sss: 600,
  philhealth: 300,
  pagibig: 100,
  taxablePay: 11000,
  withholdingTax: 87.45,
  netPay: 10912.55,
  reviewDays: 1,
};

// Split logs 06:00-08:00 and 14:00-18:00 on 2 June. The first log is outside the shift, so it
// covers no paid minute and offsets nothing. Paid windows are 09:00-13:00 and 14:00-18:00; only
// 14:00-18:00 is covered, so 09:00-13:00 = 240 min is missed. Raw late (06:00 in) and undertime
// (18:00 out) are both 0, so deductible exceeds their sum. 240 x 24,000 x 12 / 261 / 480 = 551.724 = 551.72.
// Paid minutes 9 x 480 + 240 = 4,560 = 76 h. Gross 11,448.28; taxable 10,448.28; tax 15% x 31.28 = 4.69.
const SPLITTER = { ...worked, id: 32, employeeNo: 'EMP-0007', firstName: 'Hana', lastName: 'Ong' };
const SPLITTER_LOGS = [
  ...WORKDAYS.filter((d) => d !== '2026-06-12' && d !== '2026-06-02').map((d) => log(32, d)),
  log(32, '2026-06-02', '06:00', '08:00'),
  log(32, '2026-06-02', '14:00', '18:00'),
];
const SPLITTER_ROW = {
  employee: { id: 32, employeeNo: 'EMP-0007', firstName: 'Hana', lastName: 'Ong' },
  hoursWorked: 76,
  lateMinutes: 0,
  undertimeMinutes: 0,
  deductibleMinutes: 240,
  absentDays: 0,
  overtimeMinutes: 0,
  overtimePay: 0,
  nightMinutes: 0,
  nightPremium: 0,
  holidayMinutes: 0,
  holidayPay: 0,
  basicPay: 12000,
  lateUndertimeDeduction: 551.72,
  absenceDeduction: 0,
  grossPay: 11448.28,
  sss: 600,
  philhealth: 300,
  pagibig: 100,
  taxablePay: 10448.28,
  withholdingTax: 4.69,
  netPay: 10443.59,
  reviewDays: 1,
};

const ROW_KEYS = [
  'employee',
  'hoursWorked',
  'lateMinutes',
  'undertimeMinutes',
  'deductibleMinutes',
  'absentDays',
  'overtimeMinutes',
  'overtimePay',
  'nightMinutes',
  'nightPremium',
  'holidayMinutes',
  'holidayPay',
  'basicPay',
  'lateUndertimeDeduction',
  'absenceDeduction',
  'grossPay',
  'sss',
  'philhealth',
  'pagibig',
  'taxablePay',
  'withholdingTax',
  'netPay',
  'reviewDays',
];

describe('GET /payroll/summary', () => {
  describe('authentication and validation', () => {
    it('returns 401 without a token', async () => {
      const res = await get('/payroll/summary?periodId=1');
      expect(res.status).toBe(401);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(db.user.findUnique).not.toHaveBeenCalled();
    });

    it('returns 401 for an invalid token', async () => {
      const res = await get('/payroll/summary?periodId=1', 'not-a-token');
      expect(res.status).toBe(401);
    });

    it.each([
      ['missing', ''],
      ['empty', '?periodId='],
      ['not a number', '?periodId=abc'],
      ['a decimal', '?periodId=1.5'],
      ['zero', '?periodId=0'],
      ['negative', '?periodId=-1'],
      ['an exponent', '?periodId=1e3'],
      ['padded with spaces', '?periodId=%201'],
      ['repeated', '?periodId=1&periodId=2'],
      ['beyond the safe integer range', '?periodId=99999999999999999999'],
    ])('returns 400 when periodId is %s, before any DB call', async (_label, query) => {
      const res = await get(`/payroll/summary${query}`, tokens.hr);
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatch(/periodId/);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(db.user.findUnique).not.toHaveBeenCalled();
      expect(db.payPeriod.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('access', () => {
    it.each([
      ['an employee', tokens.employee],
      ['a team lead', tokens.teamLead],
      ['an inactive HR user', tokens.inactiveHr],
      ['an HR token whose user is now an employee', tokens.demotedHr],
      ['a user that no longer exists', tokens.unknownUser],
    ])('returns 403 for %s and loads no pay data', async (_label, token) => {
      const res = await get('/payroll/summary?periodId=1', token);
      expect(res.status).toBe(403);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(db.user.findUnique).toHaveBeenCalledTimes(1);
      expect(db.payPeriod.findUnique).not.toHaveBeenCalled();
      expect(db.employee.findMany).not.toHaveBeenCalled();
    });

    it('re-reads only the role, active flag and employee id of the signed-in user', async () => {
      await get('/payroll/summary?periodId=1', tokens.hr);
      expect(db.user.findUnique).toHaveBeenCalledWith({ where: { id: 10 }, select: { role: true, isActive: true, employeeId: true } });
    });
  });

  describe('not found', () => {
    it('returns 404 for an unknown period', async () => {
      const res = await get('/payroll/summary?periodId=42', tokens.hr);
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: 'Pay period not found.' });
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      expect(db.employee.findMany).not.toHaveBeenCalled();
    });

    it('returns 404 for an id larger than any database id without querying', async () => {
      const res = await get('/payroll/summary?periodId=2147483648', tokens.hr);
      expect(res.status).toBe(404);
      expect(db.payPeriod.findUnique).not.toHaveBeenCalled();
    });
  });

  describe('success', () => {
    it.each([
      ['HR', tokens.hr],
      ['an admin', tokens.admin],
    ])('returns every row for %s', async (_label, token) => {
      const res = await get('/payroll/summary?periodId=1', token);
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      const body = await res.json();
      expect(body.rows).toHaveLength(2);
    });

    it('returns the period, rows in employee-number order and exact amounts', async () => {
      const body = await (await get('/payroll/summary?periodId=1', tokens.hr)).json();
      expect(body.period).toEqual({ id: 1, startDate: '2026-06-01', endDate: '2026-06-15', payDate: '2026-06-20', status: 'closed' });
      expect(body.rows.map((r: { employee: { employeeNo: string } }) => r.employee.employeeNo)).toEqual(['EMP-0001', 'EMP-0002']);
      expect(body.rows[0]).toEqual(STEADY_ROW);
      expect(body.rows[1]).toEqual(WORKED_ROW);
    });

    it('returns exactly the contract fields on each row and no personal data', async () => {
      const body = await (await get('/payroll/summary?periodId=1', tokens.hr)).json();
      for (const row of body.rows) {
        expect(Object.keys(row).sort()).toEqual([...ROW_KEYS].sort());
        expect(Object.keys(row.employee).sort()).toEqual(['employeeNo', 'firstName', 'id', 'lastName']);
      }
      expect(Object.keys(body).sort()).toEqual(['period', 'rows', 'totals']);
    });

    it('sums totals from the rows in centavos', async () => {
      const body = await (await get('/payroll/summary?periodId=1', tokens.hr)).json();
      expect(body.totals).toEqual({
        employees: 2,
        basicPay: 22000,
        overtimePay: 172.41,
        nightPremium: 0,
        holidayPay: 1103.45,
        lateUndertimeDeduction: 22.99,
        absenceDeduction: 1103.45,
        grossPay: 22149.42,
        sss: 1100,
        philhealth: 550,
        pagibig: 200,
        taxablePay: 20299.42,
        withholdingTax: 109.86,
        netPay: 20189.56,
      });
    });

    it('returns an empty summary for a period with no eligible employees', async () => {
      db.employee.findMany.mockResolvedValue([]);
      const body = await (await get('/payroll/summary?periodId=1', tokens.hr)).json();
      expect(body.rows).toEqual([]);
      expect(body.totals).toMatchObject({ employees: 0, grossPay: 0, netPay: 0 });
    });

    it('batches loading: a fixed Prisma call count of one per table, whatever the headcount', async () => {
      await get('/payroll/summary?periodId=1', tokens.hr);
      for (const query of [
        db.payPeriod.findUnique,
        db.payrollSetting.findMany,
        db.employee.findMany,
        db.attendanceLog.findMany,
        db.overtimeRequest.findMany,
        db.leaveRequest.findMany,
        db.holiday.findMany,
      ]) {
        expect(query).toHaveBeenCalledTimes(1);
      }
    });

    it('filters eligible employees and period data by date in the database', async () => {
      await get('/payroll/summary?periodId=1', tokens.hr);
      const range = { gte: PERIOD.startDate, lte: PERIOD.endDate };
      const eligible = { hireDate: { lte: PERIOD.endDate }, OR: [{ endDate: null }, { endDate: { gte: PERIOD.startDate } }] };
      const employeeQuery = db.employee.findMany.mock.calls[0]![0];
      expect(employeeQuery.where).toEqual(eligible);
      expect(employeeQuery.include).toBeUndefined();
      expect(Object.keys(employeeQuery.select)).not.toContain('personalInfo');
      expect(Object.keys(employeeQuery.select)).not.toContain('workEmail');
      expect(db.attendanceLog.findMany.mock.calls[0]![0].where).toEqual({ employee: eligible, shiftDate: range });
      expect(db.overtimeRequest.findMany.mock.calls[0]![0].where).toEqual({ employee: eligible, shiftDate: range });
      expect(db.leaveRequest.findMany.mock.calls[0]![0].where).toEqual({
        employee: eligible,
        status: 'approved',
        startDate: { lte: PERIOD.endDate },
        endDate: { gte: PERIOD.startDate },
      });
      expect(db.holiday.findMany.mock.calls[0]![0].where).toEqual({ holidayDate: range });
    });

    it('applies approved paid and unpaid leave', async () => {
      // Steady takes paid leave on 2 June (no log) and unpaid leave on 3 June (no log).
      db.attendanceLog.findMany.mockResolvedValue(
        LOGS.filter((l) => !(l.employeeId === 3 && ['2026-06-02', '2026-06-03'].includes(l.shiftDate.toISOString().slice(0, 10)))),
      );
      db.leaveRequest.findMany.mockResolvedValue([
        { employeeId: 3, startDate: date('2026-06-02'), endDate: date('2026-06-02'), leaveType: { isPaid: true } },
        { employeeId: 3, startDate: date('2026-06-03'), endDate: date('2026-06-03'), leaveType: { isPaid: false } },
      ]);
      const body = await (await get('/payroll/summary?periodId=1', tokens.hr)).json();
      const row = body.rows.find((r: { employee: { id: number } }) => r.employee.id === 3);
      // One absent day at 20,000 × 12 ÷ 261 = 919.540… → ₱919.54
      expect(row).toMatchObject({ absentDays: 1, absenceDeduction: 919.54, grossPay: 9080.46, hoursWorked: 64 });
    });

    it('deducts only missed paid minutes when a punch crosses the break', async () => {
      db.employee.findMany.mockResolvedValue([BREAKER, steady]);
      db.attendanceLog.findMany.mockImplementation(byEmployee([...LOGS, ...BREAKER_LOGS]));
      const res = await get('/payroll/summary?periodId=1', tokens.hr);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.rows.map((r: { employee: { employeeNo: string } }) => r.employee.employeeNo)).toEqual(['EMP-0001', 'EMP-0005']);
      expect(body.rows[0]).toEqual(STEADY_ROW);
      expect(body.rows[1]).toEqual(BREAKER_ROW);
      // Raw punches (510) are reported but are not what is charged: 450 x 24,000 x 12 / 261 / 480.
      expect(body.rows[1].lateMinutes + body.rows[1].undertimeMinutes).toBe(510);
      expect(body.totals).toEqual({
        employees: 2,
        basicPay: 22000,
        overtimePay: 0,
        nightPremium: 0,
        holidayPay: 0,
        lateUndertimeDeduction: 1034.48,
        absenceDeduction: 0,
        grossPay: 20965.52,
        sss: 1100,
        philhealth: 550,
        pagibig: 200,
        taxablePay: 19115.52,
        withholdingTax: 0,
        netPay: 19115.52,
      });
    });

    it('gives approved paid leave precedence over a deduction when the employee clocks in', async () => {
      db.employee.findMany.mockResolvedValue([LEAVER]);
      db.attendanceLog.findMany.mockImplementation(byEmployee(LEAVER_LOGS));
      db.leaveRequest.findMany.mockResolvedValue(LEAVER_LEAVE);
      const body = await (await get('/payroll/summary?periodId=1', tokens.hr)).json();
      expect(body.rows).toEqual([LEAVER_ROW]);
    });

    it('deducts the scheduled paid minutes no log covers, gaps included, and flags the split day', async () => {
      db.employee.findMany.mockResolvedValue([SPLITTER]);
      db.attendanceLog.findMany.mockImplementation(byEmployee(SPLITTER_LOGS));
      const body = await (await get('/payroll/summary?periodId=1', tokens.hr)).json();
      expect(body.rows).toEqual([SPLITTER_ROW]);
      // More deductible minutes than raw late plus undertime.
      expect(body.rows[0].deductibleMinutes).toBeGreaterThan(body.rows[0].lateMinutes + body.rows[0].undertimeMinutes);
    });

    it('sums totals across a paid-leave day and a split day', async () => {
      db.employee.findMany.mockResolvedValue([SPLITTER, LEAVER]);
      db.attendanceLog.findMany.mockImplementation(byEmployee([...LEAVER_LOGS, ...SPLITTER_LOGS]));
      db.leaveRequest.findMany.mockResolvedValue(LEAVER_LEAVE);
      const body = await (await get('/payroll/summary?periodId=1', tokens.hr)).json();
      expect(body.rows.map((r: { employee: { employeeNo: string } }) => r.employee.employeeNo)).toEqual(['EMP-0006', 'EMP-0007']);
      expect(body.totals).toEqual({
        employees: 2,
        basicPay: 24000,
        overtimePay: 0,
        nightPremium: 0,
        holidayPay: 0,
        lateUndertimeDeduction: 551.72,
        absenceDeduction: 0,
        grossPay: 23448.28,
        sss: 1200,
        philhealth: 600,
        pagibig: 200,
        taxablePay: 21448.28,
        withholdingTax: 92.14,
        netPay: 21356.14,
      });
    });

    it('fails closed with a 500 when a payroll setting is missing', async () => {
      const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
      db.payrollSetting.findMany.mockResolvedValue(SETTINGS.filter((s) => s.key !== 'sss'));
      const res = await get('/payroll/summary?periodId=1', tokens.hr);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: 'Something went wrong.' });
      spy.mockRestore();
    });

    it('returns 409 listing every employee without a shift assignment, by employee number only', async () => {
      db.employee.findMany.mockResolvedValue([UNSCHEDULED_LATE, ...EMPLOYEES, UNSCHEDULED_EARLY]);
      const res = await get('/payroll/summary?periodId=1', tokens.hr);
      expect(res.status).toBe(409);
      expect(res.headers.get('cache-control')).toBe('private, no-store');
      const text = await res.text();
      expect(JSON.parse(text)).toEqual({
        error: MISSING_SHIFT,
        employeesWithoutShift: ['EMP-0004', 'EMP-0009'],
        uncoveredDates: { 'EMP-0004': PERIOD_DAYS, 'EMP-0009': PERIOD_DAYS },
      });
      expect(text).not.toMatch(/Cara|Dino|Lim|Tan/);
    });

    it('keeps an employee whose number is a prototype key such as __proto__ in the 409', async () => {
      const prototypeKey = { ...UNSCHEDULED_EARLY, id: 12, employeeNo: '__proto__' };
      db.employee.findMany.mockResolvedValue([...EMPLOYEES, prototypeKey, GAPPED]);
      const res = await get('/payroll/summary?periodId=1', tokens.hr);
      expect(res.status).toBe(409);
      const text = await res.text();
      expect(text).toContain(`"__proto__":${JSON.stringify(PERIOD_DAYS)}`);
      const body = JSON.parse(text);
      expect(body.employeesWithoutShift).toEqual(['EMP-0003', '__proto__']);
      expect(Object.keys(body.uncoveredDates)).toEqual(['EMP-0003', '__proto__']);
      expect(Object.hasOwn(body.uncoveredDates, '__proto__')).toBe(true);
      expect(body.uncoveredDates['EMP-0003']).toEqual(['2026-06-08']);
    });

    it('returns 409 for an employed day no assignment covers, instead of borrowing a neighbour', async () => {
      db.employee.findMany.mockResolvedValue([...EMPLOYEES, GAPPED]);
      const res = await get('/payroll/summary?periodId=1', tokens.hr);
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({
        error: MISSING_SHIFT,
        employeesWithoutShift: ['EMP-0003'],
        uncoveredDates: { 'EMP-0003': ['2026-06-08'] },
      });
    });
  });
});

describe('GET /payroll/preview (regression)', () => {
  const PAY_KEYS = [
    'basicPay',
    'overtimePay',
    'nightPremium',
    'holidayPay',
    'lateUndertimeDeduction',
    'absenceDeduction',
    'grossPay',
    'sss',
    'philhealth',
    'pagibig',
    'withholdingTax',
    'netPay',
    'hoursWorked',
    'lateMinutes',
    'undertimeMinutes',
    'absentDays',
    'overtimeHours',
  ];

  it('lets an employee see their own pay with the unchanged response keys', async () => {
    const res = await get('/payroll/preview?employeeId=5&periodId=1', tokens.self);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(['employee', 'pay', 'period']);
    expect(body.period).toEqual({ id: 1, startDate: '2026-06-01', endDate: '2026-06-15', status: 'closed' });
    expect(body.employee).toEqual({ id: 5, employeeNo: 'EMP-0002', firstName: 'Ana', lastName: 'Reyes' });
    expect(Object.keys(body.pay).sort()).toEqual([...PAY_KEYS].sort());
    expect(body.pay).toEqual({
      basicPay: 12000,
      overtimePay: 172.41,
      nightPremium: 0,
      holidayPay: 1103.45,
      lateUndertimeDeduction: 22.99,
      absenceDeduction: 1103.45,
      grossPay: 12149.42,
      sss: 600,
      philhealth: 300,
      pagibig: 100,
      withholdingTax: 109.86,
      netPay: 11039.56,
      hoursWorked: 79.83,
      lateMinutes: 10,
      undertimeMinutes: 0,
      absentDays: 1,
      overtimeHours: 1,
    });
  });

  it('charges only missed paid minutes when a punch crosses the break, with the same response keys', async () => {
    db.employee.findMany.mockImplementation(async ({ where }: { where: { id?: number } }) => [BREAKER].filter((e) => e.id === where.id));
    db.attendanceLog.findMany.mockImplementation(byEmployee(BREAKER_LOGS));
    const res = await get('/payroll/preview?employeeId=7&periodId=1', tokens.hr);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(['employee', 'pay', 'period']);
    expect(Object.keys(body.pay).sort()).toEqual([...PAY_KEYS].sort());
    expect(body.pay).toEqual({
      basicPay: 12000,
      overtimePay: 0,
      nightPremium: 0,
      holidayPay: 0,
      lateUndertimeDeduction: 1034.48,
      absenceDeduction: 0,
      grossPay: 10965.52,
      sss: 600,
      philhealth: 300,
      pagibig: 100,
      withholdingTax: 0,
      netPay: 9965.52,
      hoursWorked: 72.5,
      lateMinutes: 180,
      undertimeMinutes: 330,
      absentDays: 0,
      overtimeHours: 0,
    });
  });

  it('deducts the uncovered paid minutes of split logs, with the same response keys', async () => {
    db.employee.findMany.mockImplementation(async ({ where }: { where: { id?: number } }) => [SPLITTER].filter((e) => e.id === where.id));
    db.attendanceLog.findMany.mockImplementation(byEmployee(SPLITTER_LOGS));
    const res = await get('/payroll/preview?employeeId=32&periodId=1', tokens.hr);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body).sort()).toEqual(['employee', 'pay', 'period']);
    expect(Object.keys(body.pay).sort()).toEqual([...PAY_KEYS].sort());
    expect(body.pay).toEqual({
      basicPay: 12000,
      overtimePay: 0,
      nightPremium: 0,
      holidayPay: 0,
      lateUndertimeDeduction: 551.72,
      absenceDeduction: 0,
      grossPay: 11448.28,
      sss: 600,
      philhealth: 300,
      pagibig: 100,
      withholdingTax: 4.69,
      netPay: 10443.59,
      hoursWorked: 76,
      lateMinutes: 0,
      undertimeMinutes: 0,
      absentDays: 0,
      overtimeHours: 0,
    });
  });

  it('scopes every per-employee query to the one employee', async () => {
    await get('/payroll/preview?employeeId=5&periodId=1', tokens.self);
    expect(db.employee.findMany.mock.calls[0]![0].where).toEqual({ id: 5 });
    expect(db.attendanceLog.findMany.mock.calls[0]![0].where).toMatchObject({ employeeId: 5 });
    expect(db.overtimeRequest.findMany.mock.calls[0]![0].where).toMatchObject({ employeeId: 5 });
    expect(db.leaveRequest.findMany.mock.calls[0]![0].where).toMatchObject({ employeeId: 5, status: 'approved' });
  });

  it('re-reads the user on a self-view too', async () => {
    const res = await get('/payroll/preview?employeeId=5&periodId=1', tokens.self);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(db.user.findUnique).toHaveBeenCalledWith({ where: { id: 20 }, select: { role: true, isActive: true, employeeId: true } });
  });

  it.each([
    ['a deactivated employee with an unexpired token', tokens.deactivatedSelf],
    ['a user whose stored employee differs from the token', tokens.mismatchedSelf],
  ])('returns 403 to %s asking for their own pay, before any payroll load', async (_label, token) => {
    const res = await get('/payroll/preview?employeeId=5&periodId=1', token);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'You can only see your own pay.' });
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(db.payPeriod.findUnique).not.toHaveBeenCalled();
    expect(db.employee.findMany).not.toHaveBeenCalled();
    expect(db.payrollSetting.findMany).not.toHaveBeenCalled();
  });

  it('returns 404 for an unknown employee even when the settings are broken', async () => {
    db.payrollSetting.findMany.mockResolvedValue([]);
    const res = await get('/payroll/preview?employeeId=404&periodId=1', tokens.hr);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Employee or pay period not found.' });
  });

  it.each([
    ['an employee', tokens.self],
    ['a team lead', tokens.teamLead],
    ['an inactive HR user', tokens.inactiveHr],
    ['an HR token whose user is now an employee', tokens.demotedHr],
    ['a user that no longer exists', tokens.unknownUser],
  ])("returns 403 when %s asks for another employee's pay", async (_label, token) => {
    const res = await get('/payroll/preview?employeeId=3&periodId=1', token);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'You can only see your own pay.' });
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(db.user.findUnique).toHaveBeenCalledTimes(1);
    expect(db.payPeriod.findUnique).not.toHaveBeenCalled();
    expect(db.employee.findMany).not.toHaveBeenCalled();
  });

  it.each([
    ['HR', tokens.hr, 10],
    ['an admin', tokens.admin, 11],
  ])('lets %s see any employee after re-reading the user', async (_label, token, userId) => {
    const res = await get('/payroll/preview?employeeId=3&periodId=1', token);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect((await res.json()).pay).toMatchObject({ basicPay: 10000, netPay: 9150, hoursWorked: 80, overtimeHours: 0 });
    expect(db.user.findUnique).toHaveBeenCalledWith({ where: { id: userId }, select: { role: true, isActive: true, employeeId: true } });
  });

  it('returns 409 for an employee without a shift assignment', async () => {
    db.employee.findMany.mockImplementation(async ({ where }: { where: { id?: number } }) =>
      [UNSCHEDULED_EARLY].filter((e) => e.id === where.id),
    );
    const res = await get('/payroll/preview?employeeId=8&periodId=1', tokens.hr);
    expect(res.status).toBe(409);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual({
      error: MISSING_SHIFT,
      employeesWithoutShift: ['EMP-0004'],
      uncoveredDates: { 'EMP-0004': PERIOD_DAYS },
    });
  });

  it('returns 409 for an employee with an employed day no assignment covers', async () => {
    db.employee.findMany.mockImplementation(async ({ where }: { where: { id?: number } }) => [GAPPED].filter((e) => e.id === where.id));
    const res = await get('/payroll/preview?employeeId=6&periodId=1', tokens.hr);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({
      error: MISSING_SHIFT,
      employeesWithoutShift: ['EMP-0003'],
      uncoveredDates: { 'EMP-0003': ['2026-06-08'] },
    });
  });

  it('returns 401 without a token, with the no-store header', async () => {
    const res = await get('/payroll/preview?employeeId=5&periodId=1');
    expect(res.status).toBe(401);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it.each([
    ['employeeId is missing', '?periodId=1'],
    ['periodId is missing', '?employeeId=5'],
    ['an id is not a number', '?employeeId=abc&periodId=1'],
  ])('returns 400 when %s', async (_label, query) => {
    const res = await get(`/payroll/preview${query}`, tokens.hr);
    expect(res.status).toBe(400);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual({ error: 'Use /payroll/preview?employeeId=<id>&periodId=<id>' });
  });

  it.each([
    ['the period is unknown', '?employeeId=5&periodId=42'],
    ['the employee is unknown', '?employeeId=404&periodId=1'],
  ])('returns 404 when %s', async (_label, query) => {
    const res = await get(`/payroll/preview${query}`, tokens.hr);
    expect(res.status).toBe(404);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual({ error: 'Employee or pay period not found.' });
  });
});
