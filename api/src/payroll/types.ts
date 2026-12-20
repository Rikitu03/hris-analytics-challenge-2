/**
 * Shared payroll contracts. The calculator, the loader, the route and the
 * reconciliation tooling all build against these types.
 *
 * Money inside the payroll module is integer centavos (`bigint`). It becomes
 * pesos (`number`, two decimals) only at the HTTP boundary.
 */

/** An exact fraction. `den` is always positive. */
export interface Rational {
  num: bigint;
  den: bigint;
}

export type HolidayType = 'regular' | 'special';
export type LeaveKind = 'paid' | 'unpaid';

/** Scheduled shift times, `HH:MM:SS` in Manila time. A time before `start` falls on the next day. */
export interface ShiftTimes {
  start: string;
  end: string;
  breakStart: string;
  breakMinutes: number;
}

/** One calendar day of the pay period for one employee, keyed by shift date. */
export interface DayInput {
  /** Shift date, YYYY-MM-DD. */
  date: string;
  /** True when the date is between hire date and end date, inclusive. */
  employed: boolean;
  /** From the assignment that covers the date, or the nearest assignment. */
  restDay: boolean;
  shift: ShiftTimes;
  holiday: HolidayType | null;
  /** Approved leave only. */
  leave: LeaveKind | null;
}

export interface LogEntry {
  shiftDate: string;
  timeIn: Date;
  timeOut: Date | null;
}

export interface OvertimeEntry {
  shiftDate: string;
  startAt: Date;
  endAt: Date;
  /** Raw status. The calculator pays only `approved`. */
  status: string;
}

export interface EmployeePeriodInput {
  monthlySalaryCentavos: bigint;
  /** Every calendar day of the period, in order. */
  days: DayInput[];
  logs: LogEntry[];
  overtime: OvertimeEntry[];
}

export interface TaxBracket {
  overCentavos: bigint;
  baseTaxCentavos: bigint;
  rate: Rational;
}

/** Parsed `payroll_settings`. All rates are exact. */
export interface PayrollSettings {
  workdaysPerYear: number;
  paidHoursPerDay: number;
  sss: { rate: Rational; monthlySalaryCapCentavos: bigint };
  philhealth: { rate: Rational; monthlySalaryFloorCentavos: bigint; monthlySalaryCeilingCentavos: bigint };
  pagibigPerPeriodCentavos: bigint;
  /** Ascending by `overCentavos`; the first row starts at 0. */
  withholdingTax: TaxBracket[];
  overtimeMultipliers: { regularDay: Rational; restDayOrSpecialDay: Rational; regularHoliday: Rational };
  /** Window is `HH:MM`, wrapping past midnight when `to` < `from`. */
  nightPremium: { rate: Rational; from: string; to: string };
  holidayPremium: { regularHoliday: Rational; specialDay: Rational };
}

/** Calculator output. Amounts are centavos, each line rounded once half-up. */
export interface PayLines {
  basicPay: bigint;
  overtimePay: bigint;
  nightPremium: bigint;
  holidayPay: bigint;
  lateUndertimeDeduction: bigint;
  absenceDeduction: bigint;
  grossPay: bigint;
  sss: bigint;
  philhealth: bigint;
  pagibig: bigint;
  taxablePay: bigint;
  withholdingTax: bigint;
  netPay: bigint;
  /** Paid minutes inside the shift, break excluded. Overtime is separate. */
  workedMinutes: number;
  /** Raw punch deviations, breaks included. They match the `payslips` columns. */
  lateMinutes: number;
  undertimeMinutes: number;
  /** Scheduled paid minutes missed to late and undertime, break excluded. The deduction uses these. */
  deductibleMinutes: number;
  absentDays: number;
  overtimeMinutes: number;
  nightMinutes: number;
  holidayMinutes: number;
  reviewDays: number;
}

export type CalculatePeriodPay = (input: EmployeePeriodInput, settings: PayrollSettings) => PayLines;

/** Amount fields shared by the HTTP row and the `payslips` table. */
export const AMOUNT_FIELDS = [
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
] as const;

/** Count fields shared by the HTTP row and the `payslips` table. */
export const COUNT_FIELDS = [
  'lateMinutes',
  'undertimeMinutes',
  'absentDays',
  'overtimeMinutes',
  'nightMinutes',
  'holidayMinutes',
  'reviewDays',
] as const;

export type AmountField = (typeof AMOUNT_FIELDS)[number];
export type CountField = (typeof COUNT_FIELDS)[number];

/** One row of `GET /payroll/summary`. Amounts are pesos with two decimals. */
export type PaySummaryRow = {
  employee: { id: number; employeeNo: string; firstName: string; lastName: string };
  hoursWorked: number;
  deductibleMinutes: number;
  taxablePay: number;
} & Record<AmountField, number> &
  Record<CountField, number>;

export interface PaySummaryResponse {
  period: { id: number; startDate: string; endDate: string; payDate: string; status: string };
  totals: { employees: number; taxablePay: number } & Record<AmountField, number>;
  /** Ordered by employee number. */
  rows: PaySummaryRow[];
}

/** A row to reconcile. Amounts are integer centavos as `number`. */
export interface ReconcileRow {
  employeeId: number;
  payPeriodId: number;
  values: Record<AmountField | CountField, number>;
}

export interface ReconcileReport {
  compared: number;
  matched: number;
  /** In stored payslips but not calculated. */
  missing: { employeeId: number; payPeriodId: number }[];
  /** Calculated but not in stored payslips. */
  extra: { employeeId: number; payPeriodId: number }[];
  /** Keys that occur more than once on either side. */
  duplicates: { side: 'calculated' | 'stored'; employeeId: number; payPeriodId: number; count: number }[];
  /** One entry per differing field. `delta` = calculated − stored. */
  differences: { employeeId: number; payPeriodId: number; field: AmountField | CountField; calculated: number; stored: number; delta: number }[];
  /** Number of differing rows per field. */
  differencesByField: Partial<Record<AmountField | CountField, number>>;
}
