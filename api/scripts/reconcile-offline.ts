/**
 * Offline payroll reconciliation: no database, no Docker.
 *
 * Rebuilds every employee's pay inputs from the synthetic seed CSVs in
 * `db/data/*.csv.gz`, runs them through the same production modules the API
 * uses (`buildEmployeeDays`, `parsePayrollSettings`, `calculatePeriodPay`) and
 * reconciles the result against `payslips.csv.gz`. Stored payslips are used
 * only as the comparison target, never as an input.
 *
 * Usage (from the repo root):
 *   npm --prefix api run payroll:reconcile-offline
 *   npm --prefix api run payroll:reconcile-offline -- --limit 50   (caps printed lines only)
 *   npm --prefix api run payroll:reconcile-offline -- --dump 97:3
 *
 * Every run also checks completeness against the full seed (8 closed periods,
 * 775 payslips, 4 open periods with rows), validates pay_periods.csv against
 * the documented calendar (ids 1–12, 1st–15th and 16th–last day, June–November
 * 2026), and compares each period's employee set with an eligibility rule
 * recomputed here from employees.csv.
 *
 * Prints IDs, dates, times, field names and amounts only. Exits 1 on any
 * mismatch or incomplete coverage.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { calculatePeriodPay } from '../src/payroll/calculator.js';
import { buildEmployeeDays, type AssignmentInput, type LeaveInput } from '../src/payroll/days.js';
import { pesosToCentavos } from '../src/payroll/money.js';
import {
  checkCompleteness,
  compareEligibility,
  checkCalendar,
  FULL_SEED,
  FULL_SEED_CALENDAR,
  fromPayLines,
  fromStoredPayslip,
  isCleanReport,
  reconcile,
  RECONCILE_FIELDS,
  type StoredPayslip,
} from '../src/payroll/reconcile.js';
import { parsePayrollSettings } from '../src/payroll/settings.js';
import { AMOUNT_FIELDS, COUNT_FIELDS, type EmployeePeriodInput, type HolidayType, type LogEntry, type OvertimeEntry, type ReconcileRow } from '../src/payroll/types.js';

const DATA_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../db/data');

type Row = Record<string, string>;

/** RFC 4180 CSV: quoted fields, doubled quotes, commas and newlines inside quotes. */
function parseCsv(text: string): Row[] {
  const records: string[][] = [];
  let record: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      record.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      record.push(field);
      records.push(record);
      record = [];
      field = '';
    } else field += ch;
  }
  if (quoted) throw new Error('CSV ends inside a quoted field');
  if (field !== '' || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  const [header, ...body] = records.filter((r) => !(r.length === 1 && r[0] === ''));
  if (!header) return [];
  return body.map((values, n) => {
    if (values.length !== header.length) throw new Error(`CSV row ${n + 2}: expected ${header.length} fields, got ${values.length}`);
    return Object.fromEntries(header.map((name, j) => [name, values[j]]));
  });
}

function loadTable(name: string): Row[] {
  return parseCsv(gunzipSync(readFileSync(resolve(DATA_DIR, `${name}.csv.gz`))).toString('utf8'));
}

const TIMESTAMP = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2}(?:\.\d+)?)?([+-]\d{2})(?::?(\d{2}))?$/;

/** A Postgres `timestamptz` text such as `2026-06-01 08:52:00+08`. */
function parseTimestamp(text: string): Date {
  const m = TIMESTAMP.exec(text.trim());
  if (!m) throw new Error(`Invalid timestamp: "${text}"`);
  const [, date, hm, sec = ':00', offH, offM = '00'] = m;
  const parsed = new Date(`${date}T${hm}${sec}${offH}:${offM}`);
  if (Number.isNaN(parsed.getTime())) throw new Error(`Invalid timestamp: "${text}"`);
  return parsed;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;
function date(text: string, what: string): string {
  if (!DATE.test(text)) throw new Error(`Invalid ${what}: "${text}"`);
  return text;
}
function optionalDate(text: string, what: string): string | null {
  return text === '' ? null : date(text, what);
}
function int(text: string, what: string): number {
  if (!/^-?\d+$/.test(text)) throw new Error(`Invalid ${what}: "${text}"`);
  return Number(text);
}
/** A Postgres `integer[]` literal such as `{6,7}`. */
function intArray(text: string, what: string): number[] {
  const m = /^\{(.*)\}$/.exec(text.trim());
  if (!m) throw new Error(`Invalid ${what}: "${text}"`);
  return m[1].trim() === '' ? [] : m[1].split(',').map((v) => int(v.trim(), what));
}

function groupBy<T>(items: T[], key: (item: T) => number): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const item of items) {
    const k = key(item);
    const list = map.get(k);
    if (list) list.push(item);
    else map.set(k, [item]);
  }
  return map;
}

interface Period {
  id: number;
  startDate: string;
  endDate: string;
  payDate: string;
  status: string;
}

interface Employee {
  id: number;
  hireDate: string;
  endDate: string | null;
  monthlySalaryCentavos: bigint;
}

interface Dataset {
  periods: Period[];
  employees: Employee[];
  assignments: Map<number, AssignmentInput[]>;
  holidays: Map<string, HolidayType>;
  leaves: Map<number, LeaveInput[]>;
  logs: Map<number, LogEntry[]>;
  overtime: Map<number, OvertimeEntry[]>;
  settingsRows: { key: string; value: unknown }[];
  payslips: StoredPayslip[];
}

function loadDataset(): Dataset {
  const shifts = new Map(
    loadTable('shifts').map((s) => [
      int(s.id, 'shifts.id'),
      { start: s.start_time, end: s.end_time, breakStart: s.break_start, breakMinutes: int(s.break_minutes, 'shifts.break_minutes') },
    ]),
  );

  const assignments = groupBy(
    loadTable('shift_assignments').map((a) => {
      const shift = shifts.get(int(a.shift_id, 'shift_assignments.shift_id'));
      if (!shift) throw new Error(`shift_assignments ${a.id}: unknown shift ${a.shift_id}`);
      return {
        employeeId: int(a.employee_id, 'shift_assignments.employee_id'),
        input: {
          effectiveFrom: date(a.effective_from, 'effective_from'),
          effectiveTo: optionalDate(a.effective_to, 'effective_to'),
          restDays: intArray(a.rest_days, 'rest_days'),
          shift: { ...shift },
        } satisfies AssignmentInput,
      };
    }),
    (a) => a.employeeId,
  );

  const holidays = new Map<string, HolidayType>();
  for (const h of loadTable('holidays')) {
    if (h.type !== 'regular' && h.type !== 'special') throw new Error(`holidays ${h.id}: unknown type ${h.type}`);
    holidays.set(date(h.holiday_date, 'holiday_date'), h.type);
  }

  const leaveTypes = new Map(loadTable('leave_types').map((t) => [int(t.id, 'leave_types.id'), t.is_paid === 'true']));
  const leaves = groupBy(
    loadTable('leave_requests')
      .filter((l) => l.status === 'approved')
      .map((l) => {
        const isPaid = leaveTypes.get(int(l.leave_type_id, 'leave_type_id'));
        if (isPaid === undefined) throw new Error(`leave_requests ${l.id}: unknown leave type ${l.leave_type_id}`);
        return {
          employeeId: int(l.employee_id, 'leave_requests.employee_id'),
          input: { startDate: date(l.start_date, 'start_date'), endDate: date(l.end_date, 'end_date'), isPaid } satisfies LeaveInput,
        };
      }),
    (l) => l.employeeId,
  );

  const logs = groupBy(
    loadTable('attendance_logs').map((l) => ({
      employeeId: int(l.employee_id, 'attendance_logs.employee_id'),
      input: {
        shiftDate: date(l.shift_date, 'shift_date'),
        timeIn: parseTimestamp(l.time_in),
        timeOut: l.time_out === '' ? null : parseTimestamp(l.time_out),
      } satisfies LogEntry,
    })),
    (l) => l.employeeId,
  );

  const overtime = groupBy(
    loadTable('overtime_requests').map((o) => ({
      employeeId: int(o.employee_id, 'overtime_requests.employee_id'),
      input: {
        shiftDate: date(o.shift_date, 'shift_date'),
        startAt: parseTimestamp(o.start_at),
        endAt: parseTimestamp(o.end_at),
        status: o.status,
      } satisfies OvertimeEntry,
    })),
    (o) => o.employeeId,
  );

  const unwrap = <T>(map: Map<number, { input: T }[]>): Map<number, T[]> =>
    new Map([...map].map(([k, v]) => [k, v.map((x) => x.input)]));

  return {
    periods: loadTable('pay_periods').map((p) => ({
      id: int(p.id, 'pay_periods.id'),
      startDate: date(p.start_date, 'start_date'),
      endDate: date(p.end_date, 'end_date'),
      payDate: date(p.pay_date, 'pay_date'),
      status: p.status,
    })),
    employees: loadTable('employees').map((e) => ({
      id: int(e.id, 'employees.id'),
      hireDate: date(e.hire_date, 'hire_date'),
      endDate: optionalDate(e.end_date, 'end_date'),
      monthlySalaryCentavos: pesosToCentavos(e.monthly_salary),
    })),
    assignments: unwrap(assignments),
    holidays,
    leaves: unwrap(leaves),
    logs: unwrap(logs),
    overtime: unwrap(overtime),
    settingsRows: loadTable('payroll_settings').map((s) => ({ key: s.key, value: JSON.parse(s.value) as unknown })),
    payslips: loadTable('payslips').map((p) => {
      const row = { employeeId: int(p.employee_id, 'employee_id'), payPeriodId: int(p.pay_period_id, 'pay_period_id') } as StoredPayslip;
      const snake = (field: string) => field.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
      for (const field of AMOUNT_FIELDS) row[field] = p[snake(field)];
      for (const field of COUNT_FIELDS) row[field] = int(p[snake(field)], field);
      return row;
    }),
  };
}

/**
 * Eligibility recomputed independently of the API and of `eligible` below: it
 * re-reads employees.csv and compares calendar days as numbers. Hire date <=
 * period end, and no end date or end date >= period start.
 */
function independentlyEligible(period: Period): number[] {
  const day = (text: string) => Date.parse(`${text}T00:00:00Z`);
  const start = day(period.startDate);
  const end = day(period.endDate);
  return loadTable('employees')
    .filter((e) => day(e.hire_date) <= end && (e.end_date === '' || day(e.end_date) >= start))
    .map((e) => int(e.id, 'employees.id'));
}

/** Same eligibility rule as the API: at least one employed day in the period. */
function eligible(employee: Employee, period: Period): boolean {
  return employee.hireDate <= period.endDate && (employee.endDate === null || employee.endDate >= period.startDate);
}

function periodInput(data: Dataset, employee: Employee, period: Period): EmployeePeriodInput {
  const inRange = (shiftDate: string) => period.startDate <= shiftDate && shiftDate <= period.endDate;
  return {
    monthlySalaryCentavos: employee.monthlySalaryCentavos,
    days: buildEmployeeDays({
      periodStart: period.startDate,
      periodEnd: period.endDate,
      hireDate: employee.hireDate,
      endDate: employee.endDate,
      assignments: data.assignments.get(employee.id) ?? [],
      holidays: data.holidays,
      leaves: (data.leaves.get(employee.id) ?? []).filter((l) => l.startDate <= period.endDate && l.endDate >= period.startDate),
    }),
    logs: (data.logs.get(employee.id) ?? []).filter((l) => inRange(l.shiftDate)),
    overtime: (data.overtime.get(employee.id) ?? []).filter((o) => inRange(o.shiftDate)),
  };
}

const manila = (d: Date | null): string =>
  d === null ? 'null' : new Date(d.getTime() + 8 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ');

function dump(data: Dataset, settings: ReturnType<typeof parsePayrollSettings>, employeeId: number, periodId: number): void {
  const employee = data.employees.find((e) => e.id === employeeId);
  const period = data.periods.find((p) => p.id === periodId);
  if (!employee || !period) throw new Error(`Unknown employee ${employeeId} or period ${periodId}`);
  const input = periodInput(data, employee, period);
  console.log(`# employee ${employeeId}, period ${periodId} (${period.startDate}..${period.endDate}, ${period.status})`);
  console.log(`hire ${employee.hireDate}, end ${employee.endDate ?? '-'}, monthly salary centavos ${employee.monthlySalaryCentavos}`);
  console.log('assignments:', JSON.stringify(data.assignments.get(employeeId) ?? []));
  console.log('days (date wd employed rest holiday leave):');
  for (const d of input.days) {
    const wd = new Date(`${d.date}T00:00:00Z`).getUTCDay() || 7;
    console.log(`  ${d.date} ${wd} ${d.employed ? 'E' : '-'} ${d.restDay ? 'R' : '-'} ${d.holiday ?? '-'} ${d.leave ?? '-'} ${d.shift.start}-${d.shift.end}`);
  }
  console.log('logs (shift_date in out, Manila):');
  for (const l of input.logs) console.log(`  ${l.shiftDate} ${manila(l.timeIn)} -> ${manila(l.timeOut)}`);
  console.log('overtime (shift_date start end status, Manila):');
  for (const o of input.overtime) console.log(`  ${o.shiftDate} ${manila(o.startAt)} -> ${manila(o.endAt)} ${o.status}`);
  const calc = fromPayLines(calculatePeriodPay(input, settings), employeeId, periodId).values;
  const stored = data.payslips.find((p) => p.employeeId === employeeId && p.payPeriodId === periodId);
  const storedValues = stored ? fromStoredPayslip(stored).values : null;
  console.log('field: calculated / stored (centavos or count)');
  for (const field of RECONCILE_FIELDS) {
    const mark = storedValues && storedValues[field] !== calc[field] ? '  <-- DIFF' : '';
    console.log(`  ${field}: ${calc[field]} / ${storedValues ? storedValues[field] : '-'}${mark}`);
  }
}

function argValue(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

function main(): number {
  const args = process.argv.slice(2);
  const limit = Number(argValue(args, '--limit') ?? 25);
  const started = performance.now();
  const data = loadDataset();
  const settings = parsePayrollSettings(data.settingsRows);
  const loadedMs = performance.now() - started;

  const dumpArg = argValue(args, '--dump');
  if (dumpArg) {
    const [e, p] = dumpArg.split(':').map(Number);
    dump(data, settings, e, p);
    return 0;
  }

  const calculated: ReconcileRow[] = [];
  const openCounts: { id: number; rows: number; stored: number }[] = [];
  const errors: string[] = [];
  const eligibilityProblems: string[] = [];
  for (const period of data.periods) {
    let rows = 0;
    const returnedIds: number[] = [];
    for (const employee of data.employees) {
      if (!eligible(employee, period)) continue;
      try {
        const lines = calculatePeriodPay(periodInput(data, employee, period), settings);
        rows++;
        returnedIds.push(employee.id);
        if (period.status === 'closed') calculated.push(fromPayLines(lines, employee.id, period.id));
      } catch (error) {
        errors.push(`employee ${employee.id} period ${period.id}: ${(error as Error).message}`);
      }
    }
    const expectedIds = independentlyEligible(period);
    eligibilityProblems.push(...compareEligibility(period.id, returnedIds, expectedIds));
    if (period.status === 'closed') {
      // Stored payslips are independent data: every eligible employee must have exactly one.
      const storedIds = data.payslips.filter((p) => p.payPeriodId === period.id).map((p) => p.employeeId);
      eligibilityProblems.push(...compareEligibility(period.id, storedIds, expectedIds).map((m) => `stored payslips: ${m}`));
    } else {
      openCounts.push({ id: period.id, rows, stored: data.payslips.filter((p) => p.payPeriodId === period.id).length });
    }
  }
  const computedMs = performance.now() - started - loadedMs;

  const stored = data.payslips.map(fromStoredPayslip);
  const report = reconcile(calculated, stored);

  console.log(`Offline reconciliation (seed CSVs, no DB). Loaded in ${loadedMs.toFixed(0)} ms, computed in ${computedMs.toFixed(0)} ms.`);
  console.log('\nClosed periods: period  calculated  stored  compared  matched  missing  extra  dup  diffRows');
  for (const period of data.periods.filter((p) => p.status === 'closed')) {
    const id = period.id;
    const inP = <T extends { payPeriodId: number }>(xs: T[]) => xs.filter((x) => x.payPeriodId === id);
    const sub = reconcile(inP(calculated), inP(stored));
    const diffRows = new Set(sub.differences.map((d) => d.employeeId)).size;
    console.log(
      `  ${String(id).padStart(6)}  ${String(inP(calculated).length).padStart(10)}  ${String(inP(stored).length).padStart(6)}  ${String(sub.compared).padStart(8)}  ${String(sub.matched).padStart(7)}  ${String(sub.missing.length).padStart(7)}  ${String(sub.extra.length).padStart(5)}  ${String(sub.duplicates.length).padStart(3)}  ${String(diffRows).padStart(8)}`,
    );
  }
  console.log(
    `\nOverall: compared ${report.compared}, matched ${report.matched}, missing ${report.missing.length}, extra ${report.extra.length}, duplicates ${report.duplicates.length}, differing fields ${report.differences.length}`,
  );
  console.log('Differing rows by field:', Object.keys(report.differencesByField).length ? JSON.stringify(report.differencesByField) : 'none');
  if (report.missing.length) console.log('Missing (stored, not calculated):', report.missing.slice(0, limit).map((k) => `${k.employeeId}:${k.payPeriodId}`).join(' '));
  if (report.extra.length) console.log('Extra (calculated, not stored):', report.extra.slice(0, limit).map((k) => `${k.employeeId}:${k.payPeriodId}`).join(' '));
  if (report.duplicates.length) console.log('Duplicates:', JSON.stringify(report.duplicates.slice(0, limit)));
  if (report.differences.length) {
    console.log(`\nFirst ${Math.min(limit, report.differences.length)} differences (employee period field calculated stored delta):`);
    for (const d of report.differences.slice(0, limit)) {
      console.log(`  ${d.employeeId} ${d.payPeriodId} ${d.field} ${d.calculated} ${d.stored} ${d.delta}`);
    }
  }
  console.log('\nOpen periods: period  rows  storedPayslips');
  for (const o of openCounts) console.log(`  ${String(o.id).padStart(6)}  ${String(o.rows).padStart(4)}  ${String(o.stored).padStart(14)}`);
  if (errors.length) {
    console.log(`\nCalculation errors (${errors.length}):`);
    for (const e of errors.slice(0, limit)) console.log(`  ${e}`);
  }

  const closedIds = data.periods.filter((p) => p.status === 'closed').map((p) => p.id);
  const completeness = checkCompleteness(
    { closedPeriods: closedIds, storedPayslips: stored.filter((s) => closedIds.includes(s.payPeriodId)).length, openPeriods: openCounts },
    FULL_SEED,
  );
  console.log(
    `\nCompleteness (expected ${FULL_SEED.closedPeriods} closed periods, ${FULL_SEED.storedPayslips} payslips, ${FULL_SEED.openPeriods} open periods with rows): ${completeness.length ? 'FAIL' : 'OK'}`,
  );
  if (args.includes('--limit')) console.log('  (--limit caps printed lines only; completeness is still enforced)');
  for (const c of completeness) console.log(`  ! ${c}`);
  const calendarProblems = checkCalendar(data.periods, FULL_SEED_CALENDAR);
  console.log(`Calendar (pay_periods.csv vs the ${FULL_SEED_CALENDAR.length} documented periods, Jun–Nov 2026): ${calendarProblems.length ? 'FAIL' : 'OK'}`);
  for (const c of calendarProblems) console.log(`  ! ${c}`);
  console.log(`Eligibility (recomputed from employees.csv): ${eligibilityProblems.length ? 'FAIL' : 'OK'} for ${data.periods.length} periods`);
  for (const e of eligibilityProblems.slice(0, limit)) console.log(`  ! ${e}`);

  const clean =
    isCleanReport(report) &&
    errors.length === 0 &&
    openCounts.every((o) => o.stored === 0) &&
    completeness.length === 0 &&
    calendarProblems.length === 0 &&
    eligibilityProblems.length === 0;
  console.log(`\nResult: ${clean ? 'PASS' : 'FAIL'}`);
  return clean ? 0 : 1;
}

process.exitCode = main();
