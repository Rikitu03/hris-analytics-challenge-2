import { prisma } from '../db.js';
import { dayKey } from '../lib/dates.js';
import { calculatePeriodPay } from './calculator.js';
import { buildEmployeeDays, UncoveredShiftDatesError, type LeaveInput } from './days.js';
import { pesosToCentavos, toPesos } from './money.js';
import { parsePayrollSettings } from './settings.js';
import type { AmountField, HolidayType, LogEntry, OvertimeEntry, PayLines, PaySummaryResponse, PaySummaryRow } from './types.js';

/** Largest value of a PostgreSQL `integer` id. Larger ids cannot exist, so they are "not found". */
const MAX_ID = 2_147_483_647;

/** `@db.Time` columns arrive as 1970-01-01 UTC timestamps. */
const timeOf = (value: Date) => value.toISOString().slice(11, 19);

export interface PeriodRecord {
  id: number;
  startDate: Date;
  endDate: Date;
  payDate: Date;
  status: string;
}

export interface EmployeePay {
  employee: { id: number; employeeNo: string; firstName: string; lastName: string };
  lines: PayLines;
}

/**
 * Pay cannot be worked out without a schedule, so the whole calculation stops
 * (fail closed) when any employee in scope has an employed day that no shift
 * assignment covers, or no assignment at all. Carries only employee numbers
 * and dates, never names, so HR can fix the data.
 */
export class MissingShiftAssignmentError extends Error {
  /** Sorted employee numbers. */
  readonly employeeNos: string[];
  /**
   * Employed dates with no covering assignment, by employee number, in
   * `employeeNos` order. Built with `Object.fromEntries`, so every key, even
   * `__proto__`, is an own data property and survives JSON serialisation.
   */
  readonly uncoveredDates: Record<string, string[]>;

  constructor(uncoveredDates: ReadonlyMap<string, string[]>) {
    super("Pay can't be calculated until every employee has a shift assignment.");
    this.name = 'MissingShiftAssignmentError';
    this.employeeNos = [...uncoveredDates.keys()].sort();
    this.uncoveredDates = Object.fromEntries(this.employeeNos.map((no) => [no, [...uncoveredDates.get(no)!]]));
  }
}

/** Which employees to calculate: everyone employed on at least one day of the period, or one employee. */
export type PayScope = { kind: 'eligible' } | { kind: 'employee'; employeeId: number };

export async function findPeriod(periodId: number): Promise<PeriodRecord | null> {
  if (!Number.isSafeInteger(periodId) || periodId < 1 || periodId > MAX_ID) return null;
  return prisma.payPeriod.findUnique({
    where: { id: periodId },
    select: { id: true, startDate: true, endDate: true, payDate: true, status: true },
  });
}

function holidayType(value: string, day: string): HolidayType {
  if (value === 'regular' || value === 'special') return value;
  throw new Error(`Unknown holiday type ${JSON.stringify(value)} on ${day}`);
}

function groupBy<T>(rows: T[], key: (row: T) => number): Map<number, T[]> {
  const groups = new Map<number, T[]>();
  for (const row of rows) {
    const id = key(row);
    const group = groups.get(id);
    if (group) group.push(row);
    else groups.set(id, [row]);
  }
  return groups;
}

/**
 * Calculates pay for the employees in `scope` over one period.
 *
 * Makes six Prisma calls in parallel, whatever the headcount: settings, employees
 * with their assignments and shifts, attendance logs and overtime by shift
 * date, approved leaves overlapping the period, and holidays. Logs, overtime
 * and leaves are limited to the same employees through a relation filter.
 * Only the fields the calculator needs are selected; personal info is never
 * read. Results are ordered by employee number.
 *
 * Throws `MissingShiftAssignmentError`, listing every affected employee and
 * date, when any employee in scope has an employed day without a covering
 * shift assignment. Returns `[]` for an unknown employee before the settings
 * are parsed, so a lookup miss is always "not found".
 */
export async function calculateEmployeesPay(period: PeriodRecord, scope: PayScope): Promise<EmployeePay[]> {
  if (scope.kind === 'employee' && (!Number.isSafeInteger(scope.employeeId) || scope.employeeId < 1 || scope.employeeId > MAX_ID)) {
    return [];
  }
  const range = { gte: period.startDate, lte: period.endDate };
  const eligible = { hireDate: { lte: period.endDate }, OR: [{ endDate: null }, { endDate: { gte: period.startDate } }] };
  const employeeWhere = scope.kind === 'employee' ? { id: scope.employeeId } : eligible;
  // Per-employee rows for the same employees as `employeeWhere`, filtered in the same round trip.
  const byEmployee = scope.kind === 'employee' ? { employeeId: scope.employeeId } : { employee: eligible };

  const [settingRows, employees, logs, overtime, leaves, holidays] = await Promise.all([
    prisma.payrollSetting.findMany({ select: { key: true, value: true } }),
    prisma.employee.findMany({
      where: employeeWhere,
      select: {
        id: true,
        employeeNo: true,
        firstName: true,
        lastName: true,
        hireDate: true,
        endDate: true,
        monthlySalary: true,
        shiftAssignments: {
          select: {
            effectiveFrom: true,
            effectiveTo: true,
            restDays: true,
            shift: { select: { startTime: true, endTime: true, breakStart: true, breakMinutes: true } },
          },
        },
      },
      orderBy: { employeeNo: 'asc' },
    }),
    prisma.attendanceLog.findMany({
      where: { ...byEmployee, shiftDate: range },
      select: { employeeId: true, shiftDate: true, timeIn: true, timeOut: true },
    }),
    // Every status: the calculator pays only `approved`.
    prisma.overtimeRequest.findMany({
      where: { ...byEmployee, shiftDate: range },
      select: { employeeId: true, shiftDate: true, startAt: true, endAt: true, status: true },
    }),
    prisma.leaveRequest.findMany({
      where: { ...byEmployee, status: 'approved', startDate: { lte: period.endDate }, endDate: { gte: period.startDate } },
      select: { employeeId: true, startDate: true, endDate: true, leaveType: { select: { isPaid: true } } },
    }),
    prisma.holiday.findMany({ where: { holidayDate: range }, select: { holidayDate: true, type: true } }),
  ]);

  if (scope.kind === 'employee' && employees.length === 0) return [];

  const holidayByDay = new Map(holidays.map((h) => [dayKey(h.holidayDate), holidayType(h.type, dayKey(h.holidayDate))]));
  const logsBy = groupBy(logs, (l) => l.employeeId);
  const overtimeBy = groupBy(overtime, (o) => o.employeeId);
  const leavesBy = groupBy(leaves, (l) => l.employeeId);
  const periodStart = dayKey(period.startDate);
  const periodEnd = dayKey(period.endDate);

  // Build every employee's days first so one response can list every scheduling gap.
  // A Map, not a plain object: employee numbers are data and must never hit prototype keys.
  const uncovered = new Map<string, string[]>();
  const scheduled = employees.flatMap((employee) => {
    try {
      const days = buildEmployeeDays({
        periodStart,
        periodEnd,
        hireDate: dayKey(employee.hireDate),
        endDate: employee.endDate === null ? null : dayKey(employee.endDate),
        assignments: employee.shiftAssignments.map((a) => ({
          effectiveFrom: dayKey(a.effectiveFrom),
          effectiveTo: a.effectiveTo === null ? null : dayKey(a.effectiveTo),
          restDays: a.restDays,
          shift: {
            start: timeOf(a.shift.startTime),
            end: timeOf(a.shift.endTime),
            breakStart: timeOf(a.shift.breakStart),
            breakMinutes: a.shift.breakMinutes,
          },
        })),
        holidays: holidayByDay,
        leaves: (leavesBy.get(employee.id) ?? []).map(
          (l): LeaveInput => ({ startDate: dayKey(l.startDate), endDate: dayKey(l.endDate), isPaid: l.leaveType.isPaid }),
        ),
      });
      return [{ employee, days }];
    } catch (error) {
      if (!(error instanceof UncoveredShiftDatesError)) throw error;
      uncovered.set(employee.employeeNo, error.dates);
      return [];
    }
  });
  if (uncovered.size > 0) throw new MissingShiftAssignmentError(uncovered);

  const settings = parsePayrollSettings(settingRows);
  const results = scheduled.map(({ employee, days }): EmployeePay => {
    const lines = calculatePeriodPay(
      {
        monthlySalaryCentavos: pesosToCentavos(String(employee.monthlySalary)),
        days,
        logs: (logsBy.get(employee.id) ?? []).map(
          (l): LogEntry => ({ shiftDate: dayKey(l.shiftDate), timeIn: l.timeIn, timeOut: l.timeOut }),
        ),
        overtime: (overtimeBy.get(employee.id) ?? []).map(
          (o): OvertimeEntry => ({ shiftDate: dayKey(o.shiftDate), startAt: o.startAt, endAt: o.endAt, status: o.status }),
        ),
      },
      settings,
    );
    return {
      employee: { id: employee.id, employeeNo: employee.employeeNo, firstName: employee.firstName, lastName: employee.lastName },
      lines,
    };
  });
  // The database already orders by employee number; sort again with a plain code-point comparison
  // so the order never depends on collation.
  return results.sort((a, b) => (a.employee.employeeNo < b.employee.employeeNo ? -1 : a.employee.employeeNo > b.employee.employeeNo ? 1 : 0));
}

/** Paid in-shift minutes as hours, two decimals. */
export function hoursFromMinutes(minutes: number): number {
  return Math.round((minutes * 100) / 60) / 100;
}

function toRow({ employee, lines }: EmployeePay): PaySummaryRow {
  return {
    employee,
    hoursWorked: hoursFromMinutes(lines.workedMinutes),
    lateMinutes: lines.lateMinutes,
    undertimeMinutes: lines.undertimeMinutes,
    deductibleMinutes: lines.deductibleMinutes,
    absentDays: lines.absentDays,
    overtimeMinutes: lines.overtimeMinutes,
    overtimePay: toPesos(lines.overtimePay),
    nightMinutes: lines.nightMinutes,
    nightPremium: toPesos(lines.nightPremium),
    holidayMinutes: lines.holidayMinutes,
    holidayPay: toPesos(lines.holidayPay),
    basicPay: toPesos(lines.basicPay),
    lateUndertimeDeduction: toPesos(lines.lateUndertimeDeduction),
    absenceDeduction: toPesos(lines.absenceDeduction),
    grossPay: toPesos(lines.grossPay),
    sss: toPesos(lines.sss),
    philhealth: toPesos(lines.philhealth),
    pagibig: toPesos(lines.pagibig),
    taxablePay: toPesos(lines.taxablePay),
    withholdingTax: toPesos(lines.withholdingTax),
    netPay: toPesos(lines.netPay),
    reviewDays: lines.reviewDays,
  };
}

function totalsOf(pays: EmployeePay[]): PaySummaryResponse['totals'] {
  const sum = (field: AmountField | 'taxablePay') => toPesos(pays.reduce((total, p) => total + p.lines[field], 0n));
  return {
    employees: pays.length,
    basicPay: sum('basicPay'),
    overtimePay: sum('overtimePay'),
    nightPremium: sum('nightPremium'),
    holidayPay: sum('holidayPay'),
    lateUndertimeDeduction: sum('lateUndertimeDeduction'),
    absenceDeduction: sum('absenceDeduction'),
    grossPay: sum('grossPay'),
    sss: sum('sss'),
    philhealth: sum('philhealth'),
    pagibig: sum('pagibig'),
    taxablePay: sum('taxablePay'),
    withholdingTax: sum('withholdingTax'),
    netPay: sum('netPay'),
  };
}

/**
 * Pay for every employee with at least one employed day in the period
 * (hire date ≤ period end, and no end date or end date ≥ period start).
 * Returns `null` when the period does not exist. Uses a fixed number of
 * queries, independent of headcount.
 */
export async function payPeriodSummary(periodId: number): Promise<PaySummaryResponse | null> {
  const period = await findPeriod(periodId);
  if (!period) return null;
  const pays = await calculateEmployeesPay(period, { kind: 'eligible' });
  return {
    period: {
      id: period.id,
      startDate: dayKey(period.startDate),
      endDate: dayKey(period.endDate),
      payDate: dayKey(period.payDate),
      status: period.status,
    },
    totals: totalsOf(pays),
    rows: pays.map(toRow),
  };
}
