import { getEmployeePage, searchEmployees, type EmployeePageSize } from './employee-directory';
import { fullName, type PersonName } from './format';

export function canViewPayroll(role: string) {
  return role === 'admin' || role === 'hr';
}

export interface PayPeriod {
  id: number;
  start: string;
  end: string;
  payday: string;
  status: 'open' | 'closed';
  label: string;
}

// Money is in integer centavos throughout the view and CSV source.
export interface Payslip extends PersonName {
  employeeNo: string;
  team: string;
  position: string;
  workedMinutes: number;
  lateMinutes: number;
  undertimeMinutes: number;
  deductibleMinutes: number; // Scheduled paid minutes missed. These set the deduction.
  absentDays: number;
  overtimeMinutes: number;
  nightMinutes: number;
  holidayMinutes: number;
  reviewDays: number;
  reviewDates?: string[]; // Manila shift dates, when available.
  basicPay: number;
  overtimePay: number;
  nightPremium: number;
  holidayPay: number;
  lateUndertimeDeduction: number;
  absenceDeduction: number;
  grossPay: number;
  sss: number;
  philhealth: number;
  pagibig: number;
  withholdingTax: number;
  netPay: number;
}

const currency = new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' });
const dateFormat = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });
export const formatPayday = (period: PayPeriod) => dateFormat.format(new Date(period.payday));
export const pesos = (centavos: number) => currency.format(centavos / 100);
export const deductions = (row: Payslip) => row.sss + row.philhealth + row.pagibig + row.withholdingTax;

export function reviewReason(days: number) {
  return days + (days === 1 ? ' day to check' : ' days to check');
}

export function reviewDates(row: Payslip, period: PayPeriod) {
  const dates = [...new Set(row.reviewDates)].sort();
  // Fall back to the count if the supplied dates cannot account for every flagged day.
  if (dates.length !== row.reviewDays || dates.some((date) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < period.start || date > period.end) return true;
    const day = new Date(date);
    return !Number.isFinite(day.getTime()) || !day.toISOString().startsWith(date);
  })) return [];
  return dates.map((date) => ({ date, label: dateFormat.format(new Date(date)) }));
}

export function payrollTotals(rows: Payslip[]) {
  const totals = { basicPay: 0, overtimePay: 0, grossPay: 0, deductions: 0, netPay: 0 };
  for (const row of rows) {
    totals.basicPay += row.basicPay;
    totals.overtimePay += row.overtimePay;
    totals.grossPay += row.grossPay;
    totals.deductions += deductions(row);
    totals.netPay += row.netPay;
  }
  return totals;
}

export type PayrollColumn = 'name' | keyof ReturnType<typeof payrollTotals>;
export interface PayrollFilters {
  search: string;
  team: string;
  position: string;
  review: boolean;
  sort?: PayrollColumn;
  descending?: boolean;
  page: number;
  pageSize: EmployeePageSize;
}

export function payrollView(rows: Payslip[], filters: PayrollFilters) {
  const { team, position, review, sort, descending, page, pageSize } = filters;
  const matches = searchEmployees(rows, filters.search).filter((row) =>
    (!team || row.team === team) && (!position || row.position === position));
  const flagged = matches.filter((row) => row.reviewDays > 0);
  const result = review ? flagged : matches;
  if (sort) {
    result.sort((a, b) => {
      const difference = sort === 'name' ? fullName(a).localeCompare(fullName(b), 'en')
        : sort === 'deductions' ? deductions(a) - deductions(b) : a[sort] - b[sort];
      return descending ? -difference : difference;
    });
  }
  return {
    ...getEmployeePage(result, '', String(page), String(pageSize)),
    ordered: result, all: matches.length, flagged: flagged.length,
  };
}
