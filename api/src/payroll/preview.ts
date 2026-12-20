import { dayKey } from '../lib/dates.js';
import { toPesos } from './money.js';
import { calculateEmployeesPay, findPeriod, hoursFromMinutes } from './summary.js';

/** The `pay` object of `GET /payroll/preview`. Amounts are pesos with two decimals. */
export interface PayPreview {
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
  hoursWorked: number;
  lateMinutes: number;
  undertimeMinutes: number;
  absentDays: number;
  overtimeHours: number;
}

export interface PayPreviewResponse {
  period: { id: number; startDate: string; endDate: string; status: string };
  employee: { id: number; employeeNo: string; firstName: string; lastName: string };
  pay: PayPreview;
}

/**
 * One employee's pay for one period, using the same loader and calculator as
 * the period summary. Returns `null` when the employee or period does not exist.
 */
export async function payPreview(employeeId: number, periodId: number): Promise<PayPreviewResponse | null> {
  const period = await findPeriod(periodId);
  if (!period) return null;
  const [result] = await calculateEmployeesPay(period, { kind: 'employee', employeeId });
  if (!result) return null;
  const { lines } = result;
  return {
    period: { id: period.id, startDate: dayKey(period.startDate), endDate: dayKey(period.endDate), status: period.status },
    employee: result.employee,
    pay: {
      basicPay: toPesos(lines.basicPay),
      overtimePay: toPesos(lines.overtimePay),
      nightPremium: toPesos(lines.nightPremium),
      holidayPay: toPesos(lines.holidayPay),
      lateUndertimeDeduction: toPesos(lines.lateUndertimeDeduction),
      absenceDeduction: toPesos(lines.absenceDeduction),
      grossPay: toPesos(lines.grossPay),
      sss: toPesos(lines.sss),
      philhealth: toPesos(lines.philhealth),
      pagibig: toPesos(lines.pagibig),
      withholdingTax: toPesos(lines.withholdingTax),
      netPay: toPesos(lines.netPay),
      hoursWorked: hoursFromMinutes(lines.workedMinutes),
      lateMinutes: lines.lateMinutes,
      undertimeMinutes: lines.undertimeMinutes,
      absentDays: lines.absentDays,
      overtimeHours: hoursFromMinutes(lines.overtimeMinutes),
    },
  };
}
