import type { PayPeriod, Payslip } from '../../lib/payroll';

// Synthetic data for the payroll UI tests.
const months = ['June', 'July', 'August', 'September', 'October', 'November'];
const isoDate = (date: Date) => date.toISOString().slice(0, 10);

export const periods: PayPeriod[] = Array.from({ length: 12 }, (_, index): PayPeriod => {
  const month = 5 + Math.floor(index / 2);
  const first = index % 2 === 0 ? 1 : 16;
  const end = first === 1 ? new Date(Date.UTC(2026, month, 15)) : new Date(Date.UTC(2026, month + 1, 0));
  return {
    id: index + 1,
    start: isoDate(new Date(Date.UTC(2026, month, first))),
    end: isoDate(end),
    payday: isoDate(new Date(end.getTime() + 5 * 86400000)),
    status: index < 8 ? 'closed' : 'open',
    label: months[month - 5] + ' ' + first + '–' + end.getUTCDate() + ', 2026',
  };
}).reverse();

const firstNames = ['Maya', 'Luis', 'Aurélie', 'Rafa', 'Nina', 'Sam', 'Ari', 'Tala', 'Nico', 'Cora'];
const lastNames = ['Rivera', 'Vega', 'Santos', 'Cruz', 'Tan', 'Reyes', 'Dizon', 'Garcia', 'Ocampo', 'Flores'];
const jobs = [
  ['Customer Care', 'Care Agent'], ['Quality', 'Quality Analyst'], ['Operations', 'Team Lead'],
  ['Technical Support', 'Support Engineer'], ['Customer Care', 'Team Lead'], ['Training', 'Trainer'],
];

// Precomputed examples, including the worked payslip in docs/payroll-rules.md.
const base = {
  workedMinutes: 4800, lateMinutes: 0, undertimeMinutes: 0, absentDays: 0,
  overtimeMinutes: 0, nightMinutes: 0, holidayMinutes: 0,
  basicPay: 1200000, overtimePay: 0, nightPremium: 0, holidayPay: 0,
  lateUndertimeDeduction: 0, absenceDeduction: 0, grossPay: 1200000,
  sss: 60000, philhealth: 30000, pagibig: 10000, withholdingTax: 8745, netPay: 1091255,
};
const example = {
  ...base, workedMinutes: 4790, lateMinutes: 10, absentDays: 1, overtimeMinutes: 60, holidayMinutes: 480,
  overtimePay: 17241, holidayPay: 110345, lateUndertimeDeduction: 2299, absenceDeduction: 110345,
  grossPay: 1214942, withholdingTax: 10986, netPay: 1103956,
};
const payLines = [
  base,
  { ...base, basicPay: 1050000, overtimeMinutes: 60, workedMinutes: 4800, overtimePay: 15086,
    grossPay: 1065086, sss: 52500, philhealth: 26250, withholdingTax: 0, netPay: 976336 },
  { ...base, basicPay: 1350000, nightMinutes: 840, nightPremium: 21724,
    grossPay: 1371724, sss: 67500, philhealth: 33750, withholdingTax: 32816, netPay: 1227658 },
  { ...base, basicPay: 1600000, overtimeMinutes: 120, workedMinutes: 4800, overtimePay: 45977,
    grossPay: 1645977, sss: 80000, philhealth: 40000, withholdingTax: 71142, netPay: 1444835 },
  { ...base, basicPay: 1100000, undertimeMinutes: 15, workedMinutes: 4785, lateUndertimeDeduction: 3161,
    grossPay: 1096839, sss: 55000, philhealth: 27500, withholdingTax: 0, netPay: 1004339 },
  { ...base, basicPay: 1400000, overtimeMinutes: 120, workedMinutes: 4800, overtimePay: 40230,
    grossPay: 1440230, sss: 70000, philhealth: 35000, withholdingTax: 42530, netPay: 1282700 },
  { ...base, basicPay: 1300000, grossPay: 1300000, sss: 65000, philhealth: 32500,
    withholdingTax: 22620, netPay: 1169880 },
];

export function periodRows(period: PayPeriod): Payslip[] {
  return Array.from({ length: 100 }, (_, index) => {
    const [team, position] = jobs[index % jobs.length];
    const slip = index === 0 && period.id === 1 ? example : payLines[(index + period.id) % payLines.length];
    return {
      ...slip, deductibleMinutes: slip.lateMinutes + slip.undertimeMinutes, team, position, employeeNo: 'EMP-' + String(index + 1).padStart(3, '0'),
      firstName: firstNames[index % 10], lastName: lastNames[(index + Math.floor(index / 10)) % 10],
      reviewDays: (index + period.id) % 17 === 15 ? 1 : 0,
    };
  });
}
