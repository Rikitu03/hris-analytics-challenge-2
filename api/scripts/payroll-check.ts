/**
 * Live payroll check against a loaded database.
 *
 * Starts the API in-process on a free port, signs a token for an active HR
 * user, and calls `GET /payroll/summary` for every pay period over HTTP.
 * Closed periods are reconciled against the `payslips` table (loaded
 * separately with Prisma). Open periods must return 200 with rows and have no
 * stored payslips. Each period is timed at the HTTP boundary: the first call
 * plus 3 repeats.
 *
 * Every run also checks completeness against the full seed (8 closed periods,
 * 775 payslips, 4 open periods with rows, no payslips outside the checked
 * periods), validates the `pay_periods` rows against the documented calendar
 * (ids 1–12, 1st–15th and 16th–last day, June–November 2026), verifies the
 * period metadata on every successful HTTP response, and compares each
 * period's returned employees with an eligibility set computed here in SQL,
 * independent of the API's own query.
 *
 * Usage (from the repo root, with the DB up and loaded):
 *   npm --prefix api run payroll:check
 *   npm --prefix api run payroll:check -- --limit 50   (caps printed lines only)
 * From the host, point DATABASE_URL at the published port, for example
 *   DATABASE_URL=postgresql://hris:<password>@localhost:5433/hris npm --prefix api run payroll:check
 *
 * The in-process server listens on 127.0.0.1 only.
 * Prints IDs, employee numbers, field names, amounts and timings only.
 * Exits 1 on any mismatch, incomplete coverage, eligibility difference,
 * non-200 response or call taking 2000 ms or more.
 */
import 'dotenv/config';
import type { AddressInfo } from 'node:net';
import { createApp } from '../src/app.js';
import { prisma } from '../src/db.js';
import { signToken, type Role } from '../src/lib/auth.js';
import {
  checkCompleteness,
  compareEligibility,
  checkCalendar,
  checkResponsePeriod,
  FULL_SEED,
  FULL_SEED_CALENDAR,
  type PeriodSpec,
  fromStoredPayslip,
  fromSummaryRow,
  isCleanReport,
  pesoAmountToCentavos,
  reconcile,
} from '../src/payroll/reconcile.js';
import { AMOUNT_FIELDS, COUNT_FIELDS, type PaySummaryResponse, type ReconcileRow } from '../src/payroll/types.js';

const REPEATS = 3;
const LIMIT_MS = 2000;
/** Loopback only: the check server must not be reachable from other machines. */
const HOST = '127.0.0.1';

/**
 * Employees with at least one employed day in the period, computed directly in
 * SQL and independent of the API's eligibility query: hire date <= period end,
 * and no end date or end date >= period start.
 */
async function eligibleEmployeeIds(periodId: number): Promise<number[]> {
  const rows = await prisma.$queryRaw<{ id: number }[]>`
    SELECT e.id
    FROM employees e
    JOIN pay_periods p ON p.id = ${periodId}
    WHERE e.hire_date <= p.end_date AND (e.end_date IS NULL OR e.end_date >= p.start_date)`;
  return rows.map((r) => Number(r.id));
}

/** Every `pay_periods` row, read with plain SQL and dates as YYYY-MM-DD text. */
async function payPeriodRows(): Promise<PeriodSpec[]> {
  const rows = await prisma.$queryRaw<PeriodSpec[]>`
    SELECT id,
           to_char(start_date, 'YYYY-MM-DD') AS "startDate",
           to_char(end_date, 'YYYY-MM-DD') AS "endDate",
           to_char(pay_date, 'YYYY-MM-DD') AS "payDate",
           status
    FROM pay_periods
    ORDER BY id`;
  return rows.map((r) => ({ ...r, id: Number(r.id) }));
}

interface Timed {
  status: number;
  ms: number;
  body: string;
}

interface PeriodResult {
  id: number;
  status: string;
  httpStatus: number;
  rows: number;
  stored: number;
  timings: number[];
  problems: string[];
}

function argValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function describeDatabase(): string {
  try {
    const url = new URL(process.env.DATABASE_URL ?? '');
    return `${url.hostname}:${url.port || '5432'}${url.pathname}`;
  } catch {
    return '(DATABASE_URL not set or invalid)';
  }
}

async function timedGet(url: string, token: string): Promise<Timed> {
  const started = performance.now();
  const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
  const body = await res.text();
  return { status: res.status, ms: performance.now() - started, body };
}

const payslipSelect = {
  employeeId: true,
  payPeriodId: true,
  ...Object.fromEntries([...AMOUNT_FIELDS, ...COUNT_FIELDS].map((f) => [f, true])),
} as Record<'employeeId' | 'payPeriodId' | (typeof AMOUNT_FIELDS)[number] | (typeof COUNT_FIELDS)[number], true>;

/** Totals must equal the sum of the rows, in centavos. */
function totalsProblems(body: PaySummaryResponse): string[] {
  const problems: string[] = [];
  if (body.totals.employees !== body.rows.length) {
    problems.push(`totals.employees ${body.totals.employees} != rows ${body.rows.length}`);
  }
  for (const field of [...AMOUNT_FIELDS, 'taxablePay'] as const) {
    const sum = body.rows.reduce((acc, row) => acc + pesoAmountToCentavos(row[field]), 0);
    const total = pesoAmountToCentavos(body.totals[field]);
    if (sum !== total) problems.push(`totals.${field} ${total} != sum of rows ${sum} (centavos)`);
  }
  return problems;
}

function orderProblems(body: PaySummaryResponse): string[] {
  for (let i = 1; i < body.rows.length; i++) {
    const prev = body.rows[i - 1].employee.employeeNo;
    const next = body.rows[i].employee.employeeNo;
    if (prev >= next) return [`rows not strictly ordered by employee number at index ${i} (${prev}, ${next})`];
  }
  return [];
}

async function main(): Promise<number> {
  const args = process.argv.slice(2);
  const limit = Number(argValue(args, '--limit') ?? 25);
  console.log(`Payroll check against ${describeDatabase()}`);

  const hr = await prisma.user.findFirst({
    where: { role: 'hr', isActive: true },
    select: { id: true, employeeId: true, role: true },
    orderBy: { id: 'asc' },
  });
  if (!hr) throw new Error('No active HR user found. Is the database loaded?');
  const token = signToken({ userId: hr.id, employeeId: hr.employeeId, role: hr.role as Role });
  console.log(`Signed in as active HR user id ${hr.id}`);

  const periods = await prisma.payPeriod.findMany({ select: { id: true, status: true }, orderBy: { id: 'asc' } });
  if (periods.length === 0) throw new Error('No pay periods found. Is the database loaded?');

  const server = createApp().listen(0, HOST);
  await new Promise<void>((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  const base = `http://${HOST}:${(server.address() as AddressInfo).port}`;
  const eligibilityProblems: string[] = [];

  const results: PeriodResult[] = [];
  const calculated: ReconcileRow[] = [];
  const stored: ReconcileRow[] = [];
  try {
    for (const period of periods) {
      const expectedPeriod = FULL_SEED_CALENDAR.find((entry) => entry.id === period.id);
      const url = `${base}/payroll/summary?periodId=${period.id}`;
      const calls: Timed[] = [];
      for (let i = 0; i <= REPEATS; i++) calls.push(await timedGet(url, token));
      const [first] = calls;
      const result: PeriodResult = {
        id: period.id,
        status: period.status,
        httpStatus: first.status,
        rows: 0,
        stored: 0,
        timings: calls.map((c) => c.ms),
        problems: [],
      };
      results.push(result);

      let body: PaySummaryResponse | undefined;
      for (const [i, call] of calls.entries()) {
        if (call.status !== 200) result.problems.push(`call ${i + 1} returned HTTP ${call.status}`);
        if (call.ms >= LIMIT_MS) result.problems.push(`call ${i + 1} took ${call.ms.toFixed(0)} ms (limit ${LIMIT_MS} ms)`);
        if (call.status !== 200) continue;
        if (i > 0 && call.body !== first.body) result.problems.push(`call ${i + 1} body differs from the first call`);

        let response: PaySummaryResponse | null;
        try {
          response = JSON.parse(call.body) as PaySummaryResponse | null;
        } catch {
          result.problems.push(`call ${i + 1} returned invalid JSON`);
          continue;
        }
        const problems = checkResponsePeriod(response?.period, expectedPeriod);
        result.problems.push(...problems.map((problem) => `call ${i + 1}: ${problem}`));
        if (i === 0 && response) body = response;
      }

      const storedRows = (await prisma.payslip.findMany({ where: { payPeriodId: period.id }, select: payslipSelect })).map(
        fromStoredPayslip,
      );
      result.stored = storedRows.length;
      // Closed-period payslips always join the reconciliation, so a failed call shows up as missing rows.
      if (period.status === 'closed') stored.push(...storedRows);
      const expectedIds = await eligibleEmployeeIds(period.id);
      if (period.status === 'closed') {
        // Stored payslips are independent data: every eligible employee must have exactly one.
        const storedIds = storedRows.map((r) => r.employeeId);
        eligibilityProblems.push(...compareEligibility(period.id, storedIds, expectedIds).map((m) => `stored payslips: ${m}`));
      }
      if (!body) continue;

      result.rows = body.rows.length;
      result.problems.push(...totalsProblems(body), ...orderProblems(body));
      eligibilityProblems.push(...compareEligibility(period.id, body.rows.map((row) => row.employee.id), expectedIds));

      if (period.status === 'closed') {
        calculated.push(...body.rows.map((row) => fromSummaryRow(row, period.id)));
      } else {
        if (result.rows === 0) result.problems.push('open period returned no rows');
        if (result.stored !== 0) result.problems.push(`open period has ${result.stored} stored payslips`);
      }
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  const report = reconcile(calculated, stored);
  const closedIds = results.filter((r) => r.status === 'closed').map((r) => r.id);
  const completeness = checkCompleteness(
    {
      closedPeriods: closedIds,
      storedPayslips: stored.length,
      openPeriods: results.filter((r) => r.status !== 'closed').map((r) => ({ id: r.id, rows: r.rows, stored: r.stored })),
    },
    FULL_SEED,
  );
  const payslipsInTable = await prisma.payslip.count();
  if (payslipsInTable !== stored.length) {
    completeness.push(`payslips table has ${payslipsInTable} rows, but ${stored.length} were compared`);
  }

  console.log('\nperiod  status  http  rows  stored  compared  matched  missing  extra  dup  diffRows  first/r1/r2/r3 ms  slowest');
  for (const r of results) {
    const inP = <T extends { payPeriodId: number }>(xs: T[]) => xs.filter((x) => x.payPeriodId === r.id);
    const sub = r.status === 'closed' ? reconcile(inP(calculated), inP(stored)) : null;
    const diffRows = sub ? new Set(sub.differences.map((d) => d.employeeId)).size : 0;
    const cols = [
      String(r.id).padStart(6),
      r.status.padEnd(6),
      String(r.httpStatus).padStart(4),
      String(r.rows).padStart(4),
      String(r.stored).padStart(6),
      String(sub?.compared ?? '-').padStart(8),
      String(sub?.matched ?? '-').padStart(7),
      String(sub?.missing.length ?? '-').padStart(7),
      String(sub?.extra.length ?? '-').padStart(5),
      String(sub?.duplicates.length ?? '-').padStart(3),
      String(sub ? diffRows : '-').padStart(8),
      r.timings.map((t) => t.toFixed(0)).join('/').padStart(17),
      `${Math.max(...r.timings).toFixed(0)}`.padStart(7),
    ];
    console.log(cols.join('  '));
    for (const p of r.problems.slice(0, limit)) console.log(`        ! ${p}`);
  }

  const all = results.flatMap((r) => r.timings.map((ms) => ({ id: r.id, ms })));
  const slowest = all.reduce((a, b) => (b.ms > a.ms ? b : a));
  console.log(
    `\nClosed periods overall: compared ${report.compared}, matched ${report.matched}, missing ${report.missing.length}, extra ${report.extra.length}, duplicates ${report.duplicates.length}, differing fields ${report.differences.length}`,
  );
  console.log('Differing rows by field:', Object.keys(report.differencesByField).length ? JSON.stringify(report.differencesByField) : 'none');
  if (report.missing.length) console.log('Missing (stored, not returned):', report.missing.slice(0, limit).map((k) => `${k.employeeId}:${k.payPeriodId}`).join(' '));
  if (report.extra.length) console.log('Extra (returned, not stored):', report.extra.slice(0, limit).map((k) => `${k.employeeId}:${k.payPeriodId}`).join(' '));
  if (report.duplicates.length) console.log('Duplicates:', JSON.stringify(report.duplicates.slice(0, limit)));
  if (report.differences.length) {
    console.log(`First ${Math.min(limit, report.differences.length)} differences (employee period field calculated stored delta):`);
    for (const d of report.differences.slice(0, limit)) console.log(`  ${d.employeeId} ${d.payPeriodId} ${d.field} ${d.calculated} ${d.stored} ${d.delta}`);
  }
  const open = results.filter((r) => r.status !== 'closed');
  console.log(`Open periods: ${open.map((r) => `${r.id}=${r.httpStatus}/${r.rows} rows/${r.stored} stored`).join(', ') || 'none'}`);
  console.log(`Slowest call: period ${slowest.id}, ${slowest.ms.toFixed(0)} ms (limit < ${LIMIT_MS} ms, ${all.length} calls)`);

  console.log(
    `Completeness (expected ${FULL_SEED.closedPeriods} closed periods, ${FULL_SEED.storedPayslips} payslips, ${FULL_SEED.openPeriods} open periods with rows): ${completeness.length ? 'FAIL' : 'OK'}`,
  );
  if (args.includes('--limit')) console.log('  (--limit caps printed lines only; completeness is still enforced)');
  for (const c of completeness) console.log(`  ! ${c}`);
  const calendarProblems = checkCalendar(await payPeriodRows(), FULL_SEED_CALENDAR);
  console.log(`Calendar (pay_periods vs the ${FULL_SEED_CALENDAR.length} documented periods, Jun–Nov 2026): ${calendarProblems.length ? 'FAIL' : 'OK'}`);
  for (const c of calendarProblems) console.log(`  ! ${c}`);
  console.log(`Eligibility (independent SQL): ${eligibilityProblems.length ? 'FAIL' : 'OK'} for ${results.length} periods`);
  for (const e of eligibilityProblems.slice(0, limit)) console.log(`  ! ${e}`);

  const pass =
    isCleanReport(report) &&
    report.compared > 0 &&
    results.every((r) => r.problems.length === 0) &&
    completeness.length === 0 &&
    calendarProblems.length === 0 &&
    eligibilityProblems.length === 0;
  console.log(`\nResult: ${pass ? 'PASS' : 'FAIL'}`);
  return pass ? 0 : 1;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    console.error('Payroll check failed to run:', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
