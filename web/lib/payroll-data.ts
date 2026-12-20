import { api, ApiError } from './api';
import { isReadFailure } from './page-data';
import type { PayPeriod, Payslip } from './payroll';

interface ApiPeriod {
  id: number;
  startDate: string;
  endDate: string;
  payDate: string;
  status: PayPeriod['status'];
}

// Pay lines use the same names in the API and the page. The API sends pesos, the page uses centavos.
const AMOUNTS = [
  'basicPay', 'overtimePay', 'nightPremium', 'holidayPay', 'lateUndertimeDeduction', 'absenceDeduction',
  'grossPay', 'sss', 'philhealth', 'pagibig', 'withholdingTax', 'netPay',
] as const;
const COUNTS = [
  'lateMinutes', 'undertimeMinutes', 'deductibleMinutes', 'absentDays',
  'overtimeMinutes', 'nightMinutes', 'holidayMinutes', 'reviewDays',
] as const;

export type ApiPayRow = {
  employee: { employeeNo: string; firstName: string; lastName: string };
  hoursWorked: number;
} & Record<(typeof AMOUNTS)[number] | (typeof COUNTS)[number], number>;

export interface ApiDirectoryEntry {
  employeeNo: string;
  team: { name: string };
  position: { title: string };
}

export type PayrollResult =
  | { status: 'ready'; periods: PayPeriod[]; period: PayPeriod; rows: Payslip[] }
  /** Pay exists or is expected for the period, but the data behind it needs fixing first. */
  | { status: 'incomplete'; periods: PayPeriod[]; period: PayPeriod; message: string }
  | { status: 'expired' }
  | { status: 'forbidden' }
  | { status: 'unavailable' }
  | { status: 'no-periods' }
  | { status: 'unknown-period' };

const monthName = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'long' });
const shortDate = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' });

export function toPayPeriod({ id, startDate, endDate, payDate, status }: ApiPeriod): PayPeriod {
  const start = new Date(startDate);
  return {
    id, start: startDate, end: endDate, payday: payDate, status,
    label: `${monthName.format(start)} ${start.getUTCDate()}–${new Date(endDate).getUTCDate()}, ${start.getUTCFullYear()}`,
  };
}

/** Joins pay to the directory. `unmatched` lists employees whose team and position are unknown. */
export function toPayslips(payRows: readonly ApiPayRow[], directory: readonly ApiDirectoryEntry[]) {
  const people = new Map(directory.map((person) => [person.employeeNo, person]));
  const rows: Payslip[] = [];
  const unmatched: string[] = [];
  for (const pay of payRows) {
    const { employeeNo, firstName, lastName } = pay.employee;
    const person = people.get(employeeNo);
    if (!person?.team?.name || !person.position?.title) {
      unmatched.push(employeeNo);
      continue;
    }
    const amounts = Object.fromEntries(AMOUNTS.map((key) => [key, Math.round(pay[key] * 100)]));
    const counts = Object.fromEntries(COUNTS.map((key) => [key, pay[key]]));
    rows.push({
      employeeNo, firstName, lastName, team: person.team.name, position: person.position.title,
      workedMinutes: Math.round(pay.hoursWorked * 60), ...counts, ...amounts,
    } as Payslip);
  }
  return { rows, unmatched };
}

function missingShiftMessage({ employeesWithoutShift, uncoveredDates }: Record<string, unknown>) {
  const numbers = Array.isArray(employeesWithoutShift) ? employeesWithoutShift as string[] : [];
  const dates = (uncoveredDates ?? {}) as Record<string, string[]>;
  const affected = numbers.map((employeeNo) => {
    const days = Object.hasOwn(dates, employeeNo) ? dates[employeeNo] : [];
    return days.length ? `${employeeNo} (${days.map((day) => shortDate.format(new Date(day))).join('; ')})` : employeeNo;
  });
  return 'Some employees have no shift assignment for part of this period, so pay can’t be calculated. '
    + (affected.length ? `Add the missing assignments, then try again: ${affected.join(', ')}.` : 'Add the missing assignments, then try again.');
}

/**
 * Loads one period's payroll for the page or the CSV, or says why it can't.
 * `id` comes from the URL or the browser. Without one, the latest period is used.
 */
export async function loadPayroll(id?: unknown): Promise<PayrollResult> {
  if (id !== undefined && !(typeof id === 'string' && /^[1-9]\d*$/.test(id) && Number.isSafeInteger(Number(id)))) return { status: 'unknown-period' };

  const getPeriods = api<{ data: ApiPeriod[] }>('/payroll/periods').then(({ data }) => data.map(toPayPeriod));
  const getSummary = async (periodId: string | number) =>
    (await api<{ rows: ApiPayRow[] }>('/payroll/summary?periodId=' + periodId)).rows;
  // Only the default view has to wait for the period list before it can ask for pay.
  const requests = await Promise.allSettled([
    getPeriods,
    typeof id === 'string' ? getSummary(id) : getPeriods.then(([latest]) => latest ? getSummary(latest.id) : []),
    api<{ data: ApiDirectoryEntry[] }>('/employees/export').then(({ data }) => data),
  ]);

  const errors = requests.flatMap((request) => request.status === 'rejected' ? [request.reason as unknown] : []);
  const unexpected = errors.find((error) => !isReadFailure(error));
  if (unexpected) throw unexpected;
  const failed = (status: number) => errors.find((error) => error instanceof ApiError && error.status === status) as ApiError | undefined;
  if (failed(401)) return { status: 'expired' };
  if (failed(403)) return { status: 'forbidden' };

  const [periodList, summary, directory] = requests;
  if (periodList.status === 'rejected') return { status: 'unavailable' };
  const periods = periodList.value;
  if (!periods.length) return { status: 'no-periods' };
  const period = id === undefined ? periods[0] : periods.find((item) => String(item.id) === id);
  if (!period) return { status: 'unknown-period' };

  if (summary.status === 'rejected' && summary.reason instanceof ApiError && summary.reason.status === 404) {
    return { status: 'unknown-period' };
  }
  const missingShift = failed(409);
  if (missingShift) return { status: 'incomplete', periods, period, message: missingShiftMessage(missingShift.details) };
  if (summary.status === 'rejected' || directory.status === 'rejected'
    || !Array.isArray(summary.value) || !Array.isArray(directory.value)) return { status: 'unavailable' };

  const { rows, unmatched } = toPayslips(summary.value, directory.value);
  if (unmatched.length) {
    return {
      status: 'incomplete', periods, period,
      message: `Some employees have pay but no team and position in the employee directory. Check their records, then try again: ${unmatched.join(', ')}.`,
    };
  }
  return { status: 'ready', periods, period, rows };
}
