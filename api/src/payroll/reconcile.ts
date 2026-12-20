/**
 * Pure reconciliation of calculated pay against stored payslips.
 *
 * Amounts are compared as integer centavos and counts as integers, so a
 * one-centavo difference is always reported. Nothing here touches the DB.
 */
import {
  AMOUNT_FIELDS,
  COUNT_FIELDS,
  type AmountField,
  type CountField,
  type PayLines,
  type PaySummaryRow,
  type ReconcileReport,
  type ReconcileRow,
} from './types.js';
import { pesosToCentavos } from './money.js';

export type ReconcileField = AmountField | CountField;

/** Every compared field, amounts first, in contract order. */
export const RECONCILE_FIELDS: readonly ReconcileField[] = [...AMOUNT_FIELDS, ...COUNT_FIELDS];

/** A value that prints as a decimal string, such as a Prisma `Decimal`. */
export type DecimalLike = string | number | { toString(): string };

/** A stored `payslips` row as Prisma returns it (amounts in pesos). */
export type StoredPayslip = { employeeId: number; payPeriodId: number } & Record<AmountField, DecimalLike> &
  Record<CountField, number>;

/**
 * A peso amount from an HTTP response (two-decimal `number`) to integer
 * centavos as a `number`. `Math.round(x * 100)` is exact for values that were
 * produced from integer centavos. Not the same as money.ts `pesosToCentavos`,
 * which parses exact decimals to `bigint`.
 */
export function pesoAmountToCentavos(pesos: number): number {
  if (!Number.isFinite(pesos)) throw new Error(`Invalid peso amount: ${pesos}`);
  const centavos = Math.round(pesos * 100);
  return Object.is(centavos, -0) ? 0 : centavos;
}

/**
 * A stored decimal amount (string, number or Prisma `Decimal`) to integer
 * centavos as a `number`. Parsed exactly by money.ts; throws unless it is a
 * whole number of centavos within the safe integer range.
 */
export function decimalToCentavos(value: DecimalLike): number {
  const centavos = Number(pesosToCentavos(String(value)));
  if (!Number.isSafeInteger(centavos)) throw new Error(`Decimal amount out of range: "${String(value)}"`);
  return Object.is(centavos, -0) ? 0 : centavos;
}

function assertCount(field: CountField, value: number): number {
  if (!Number.isInteger(value)) throw new Error(`Invalid ${field}: ${value}`);
  return value;
}

/** A `GET /payroll/summary` row to a reconcile row. */
export function fromSummaryRow(row: PaySummaryRow, payPeriodId: number): ReconcileRow {
  const values = {} as Record<ReconcileField, number>;
  for (const field of AMOUNT_FIELDS) values[field] = pesoAmountToCentavos(row[field]);
  for (const field of COUNT_FIELDS) values[field] = assertCount(field, row[field]);
  return { employeeId: row.employee.id, payPeriodId, values };
}

/** A stored `payslips` row to a reconcile row. */
export function fromStoredPayslip(row: StoredPayslip): ReconcileRow {
  const values = {} as Record<ReconcileField, number>;
  for (const field of AMOUNT_FIELDS) values[field] = decimalToCentavos(row[field]);
  for (const field of COUNT_FIELDS) values[field] = assertCount(field, Number(row[field]));
  return { employeeId: row.employeeId, payPeriodId: row.payPeriodId, values };
}

/** Calculator output (centavos as `bigint`) to a reconcile row. */
export function fromPayLines(lines: PayLines, employeeId: number, payPeriodId: number): ReconcileRow {
  const values = {} as Record<ReconcileField, number>;
  for (const field of AMOUNT_FIELDS) {
    const centavos = Number(lines[field]);
    if (!Number.isSafeInteger(centavos)) throw new Error(`Amount out of range for ${field}: ${lines[field]}`);
    values[field] = centavos;
  }
  for (const field of COUNT_FIELDS) values[field] = assertCount(field, lines[field]);
  return { employeeId, payPeriodId, values };
}

function keyOf(row: { employeeId: number; payPeriodId: number }): string {
  return `${row.payPeriodId}:${row.employeeId}`;
}

function byKey(a: { employeeId: number; payPeriodId: number }, b: { employeeId: number; payPeriodId: number }): number {
  return a.payPeriodId - b.payPeriodId || a.employeeId - b.employeeId;
}

function group(rows: ReconcileRow[]): Map<string, ReconcileRow[]> {
  const groups = new Map<string, ReconcileRow[]>();
  for (const row of rows) {
    const key = keyOf(row);
    const list = groups.get(key);
    if (list) list.push(row);
    else groups.set(key, [row]);
  }
  return groups;
}

/**
 * Joins calculated and stored rows on (employeeId, payPeriodId).
 *
 * `compared` counts keys present on both sides. A key that is duplicated is
 * reported in `duplicates` and compared using its first row on each side.
 * `matched` counts compared keys with no differing field. Output lists are
 * sorted by period, then employee, then field order.
 */
export function reconcile(calculated: ReconcileRow[], stored: ReconcileRow[]): ReconcileReport {
  const calc = group(calculated);
  const store = group(stored);

  const report: ReconcileReport = {
    compared: 0,
    matched: 0,
    missing: [],
    extra: [],
    duplicates: [],
    differences: [],
    differencesByField: {},
  };

  for (const [side, groups] of [
    ['calculated', calc],
    ['stored', store],
  ] as const) {
    for (const rows of groups.values()) {
      if (rows.length > 1) {
        const { employeeId, payPeriodId } = rows[0];
        report.duplicates.push({ side, employeeId, payPeriodId, count: rows.length });
      }
    }
  }

  for (const [key, storedRows] of store) {
    const { employeeId, payPeriodId } = storedRows[0];
    const calcRows = calc.get(key);
    if (!calcRows) {
      report.missing.push({ employeeId, payPeriodId });
      continue;
    }
    report.compared += 1;
    const a = calcRows[0].values;
    const b = storedRows[0].values;
    let differs = false;
    for (const field of RECONCILE_FIELDS) {
      if (a[field] === b[field]) continue;
      differs = true;
      report.differences.push({ employeeId, payPeriodId, field, calculated: a[field], stored: b[field], delta: a[field] - b[field] });
      report.differencesByField[field] = (report.differencesByField[field] ?? 0) + 1;
    }
    if (!differs) report.matched += 1;
  }

  for (const [key, calcRows] of calc) {
    if (!store.has(key)) report.extra.push({ employeeId: calcRows[0].employeeId, payPeriodId: calcRows[0].payPeriodId });
  }

  report.missing.sort(byKey);
  report.extra.sort(byKey);
  report.duplicates.sort((a, b) => byKey(a, b) || a.side.localeCompare(b.side));
  report.differences.sort((a, b) => byKey(a, b) || RECONCILE_FIELDS.indexOf(a.field) - RECONCILE_FIELDS.indexOf(b.field));
  return report;
}

/** True when every stored row was matched exactly and nothing is missing, extra or duplicated. */
export function isCleanReport(report: ReconcileReport): boolean {
  return (
    report.compared === report.matched &&
    report.missing.length === 0 &&
    report.extra.length === 0 &&
    report.duplicates.length === 0 &&
    report.differences.length === 0
  );
}

/** What a checker actually covered in one run. */
export interface CompletenessInput {
  /** Ids of the closed periods that were reconciled. */
  closedPeriods: number[];
  /** Stored payslip rows that took part in the reconciliation. */
  storedPayslips: number;
  /** Each open period checked, with the rows returned and the payslips stored for it. */
  openPeriods: { id: number; rows: number; stored: number }[];
}

export interface CompletenessExpectation {
  closedPeriods: number;
  storedPayslips: number;
  openPeriods: number;
}

/** The synthetic seed in `db/data`: June–September closed with 775 payslips, October–November open. */
export const FULL_SEED: CompletenessExpectation = { closedPeriods: 8, storedPayslips: 775, openPeriods: 4 };

/**
 * Checks that a run covered the whole data set, so a clean reconciliation of
 * a partial run cannot pass. Returns one message per failure; empty means complete.
 */
export function checkCompleteness(actual: CompletenessInput, expected: CompletenessExpectation): string[] {
  const failures: string[] = [];
  const ids = [...actual.closedPeriods, ...actual.openPeriods.map((p) => p.id)];
  const repeated = [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))].sort((a, b) => a - b);
  for (const id of repeated) failures.push(`period ${id} was checked more than once`);
  if (actual.closedPeriods.length !== expected.closedPeriods) {
    failures.push(`expected ${expected.closedPeriods} closed periods, checked ${actual.closedPeriods.length}`);
  }
  if (actual.storedPayslips !== expected.storedPayslips) {
    failures.push(`expected ${expected.storedPayslips} stored payslips, compared ${actual.storedPayslips}`);
  }
  if (actual.openPeriods.length !== expected.openPeriods) {
    failures.push(`expected ${expected.openPeriods} open periods, checked ${actual.openPeriods.length}`);
  }
  for (const open of actual.openPeriods) {
    if (open.rows < 1) failures.push(`open period ${open.id} returned no rows`);
    if (open.stored !== 0) failures.push(`open period ${open.id} has ${open.stored} stored payslips`);
  }
  return failures;
}

/**
 * Compares the employee ids a period returned with an independently computed
 * eligible set. Returns one message per kind of difference; empty means identical.
 */
export function compareEligibility(periodId: number, returnedIds: number[], expectedIds: number[]): string[] {
  const returned = new Set(returnedIds);
  const expected = new Set(expectedIds);
  const list = (ids: Iterable<number>) => [...ids].sort((a, b) => a - b).join(', ');
  const failures: string[] = [];
  const repeated = new Set(returnedIds.filter((id, i) => returnedIds.indexOf(id) !== i));
  if (repeated.size) failures.push(`period ${periodId}: returned more than once: ${list(repeated)}`);
  const notReturned = [...expected].filter((id) => !returned.has(id));
  if (notReturned.length) failures.push(`period ${periodId}: eligible but not returned: ${list(notReturned)}`);
  const notEligible = [...returned].filter((id) => !expected.has(id));
  if (notEligible.length) failures.push(`period ${periodId}: returned but not eligible: ${list(notEligible)}`);
  return failures;
}

/** One pay period as stored in `pay_periods`. Dates are YYYY-MM-DD. */
export interface PeriodSpec {
  id: number;
  startDate: string;
  endDate: string;
  payDate: string;
  status: string;
}

/**
 * The pay calendar the seed must have, written out from docs/payroll-rules.md
 * rather than derived from data: two periods a month (1st–15th and 16th–last
 * day), pay day 5 days after the end, June–September 2026 closed and
 * October–November open, ids 1–12 in date order.
 */
export const FULL_SEED_CALENDAR: readonly Readonly<PeriodSpec>[] = [
  { id: 1, startDate: '2026-06-01', endDate: '2026-06-15', payDate: '2026-06-20', status: 'closed' },
  { id: 2, startDate: '2026-06-16', endDate: '2026-06-30', payDate: '2026-07-05', status: 'closed' },
  { id: 3, startDate: '2026-07-01', endDate: '2026-07-15', payDate: '2026-07-20', status: 'closed' },
  { id: 4, startDate: '2026-07-16', endDate: '2026-07-31', payDate: '2026-08-05', status: 'closed' },
  { id: 5, startDate: '2026-08-01', endDate: '2026-08-15', payDate: '2026-08-20', status: 'closed' },
  { id: 6, startDate: '2026-08-16', endDate: '2026-08-31', payDate: '2026-09-05', status: 'closed' },
  { id: 7, startDate: '2026-09-01', endDate: '2026-09-15', payDate: '2026-09-20', status: 'closed' },
  { id: 8, startDate: '2026-09-16', endDate: '2026-09-30', payDate: '2026-10-05', status: 'closed' },
  { id: 9, startDate: '2026-10-01', endDate: '2026-10-15', payDate: '2026-10-20', status: 'open' },
  { id: 10, startDate: '2026-10-16', endDate: '2026-10-31', payDate: '2026-11-05', status: 'open' },
  { id: 11, startDate: '2026-11-01', endDate: '2026-11-15', payDate: '2026-11-20', status: 'open' },
  { id: 12, startDate: '2026-11-16', endDate: '2026-11-30', payDate: '2026-12-05', status: 'open' },
];

/** Checks HTTP period metadata against the calendar entry for the requested period. */
export function checkResponsePeriod(actual: unknown, expected: Readonly<PeriodSpec> | undefined): string[] {
  const period = typeof actual === 'object' && actual !== null && !Array.isArray(actual)
    ? actual as Record<string, unknown>
    : undefined;
  if (!expected) {
    const id = typeof period?.id === 'number' ? ` ${period.id}` : '';
    return [`response for period${id}: not in the expected calendar`];
  }

  const prefix = `response for period ${expected.id}`;
  if (!period) return [`${prefix}: missing or invalid period object`];

  const failures: string[] = [];
  for (const field of ['id', 'startDate', 'endDate', 'payDate', 'status'] as const) {
    const value = period[field];
    const wanted = expected[field];
    if (value === wanted) continue;
    const received = typeof value === typeof wanted ? value : '(missing or invalid)';
    failures.push(`${prefix}: ${field} ${received}, expected ${wanted}`);
  }
  return failures;
}

const DAY_MS = 86_400_000;
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

/**
 * Checks the periods actually present against the expected calendar. It
 * reports duplicated, missing and unexpected ids, wrong dates or status for an
 * id, a date range repeated under another id, invalid ranges, overlaps, gaps
 * and ids out of date order. Returns one message per failure; empty means it matches.
 */
export function checkCalendar(actual: readonly PeriodSpec[], expected: readonly PeriodSpec[]): string[] {
  const failures: string[] = [];
  const byId = new Map<number, PeriodSpec>();
  const counts = new Map<number, number>();
  for (const p of actual) {
    counts.set(p.id, (counts.get(p.id) ?? 0) + 1);
    if (!byId.has(p.id)) byId.set(p.id, p);
  }
  for (const [id, n] of [...counts].sort((a, b) => a[0] - b[0])) if (n > 1) failures.push(`period ${id} appears ${n} times`);

  const expectedIds = new Set(expected.map((p) => p.id));
  for (const want of expected) {
    const got = byId.get(want.id);
    if (!got) {
      failures.push(`period ${want.id} is missing`);
      continue;
    }
    for (const field of ['startDate', 'endDate', 'payDate', 'status'] as const) {
      if (got[field] !== want[field]) failures.push(`period ${want.id}: ${field} ${got[field]}, expected ${want[field]}`);
    }
  }
  for (const id of [...byId.keys()].sort((a, b) => a - b)) {
    if (!expectedIds.has(id)) failures.push(`period ${id} is not in the expected calendar`);
  }

  const periods = [...byId.values()];
  for (const p of periods) {
    if (!(dayNumber(p.startDate) <= dayNumber(p.endDate))) failures.push(`period ${p.id}: start ${p.startDate} is after end ${p.endDate}`);
  }
  const seenRange = new Map<string, number>();
  for (const p of [...periods].sort((a, b) => a.id - b.id)) {
    const range = `${p.startDate}..${p.endDate}`;
    const first = seenRange.get(range);
    if (first === undefined) seenRange.set(range, p.id);
    else failures.push(`periods ${first} and ${p.id} have the same date range ${range}`);
  }

  const ordered = [...periods].sort((a, b) => dayNumber(a.startDate) - dayNumber(b.startDate) || a.id - b.id);
  for (let i = 1; i < ordered.length; i++) {
    const prev = ordered[i - 1];
    const next = ordered[i];
    if (prev.startDate === next.startDate && prev.endDate === next.endDate) continue; // reported as a duplicate range
    const prevEnd = dayNumber(prev.endDate);
    const nextStart = dayNumber(next.startDate);
    if (nextStart <= prevEnd) {
      failures.push(`period ${prev.id} (${prev.startDate}..${prev.endDate}) overlaps period ${next.id} (${next.startDate}..${next.endDate})`);
    } else if (nextStart > prevEnd + 1) {
      failures.push(`gap between period ${prev.id} (ends ${prev.endDate}) and period ${next.id} (starts ${next.startDate})`);
    }
  }
  for (let i = 1; i < ordered.length; i++) {
    if (ordered[i].id < ordered[i - 1].id) failures.push(`period ids are not in date order: ${ordered[i - 1].id} starts before ${ordered[i].id}`);
  }
  return failures;
}
