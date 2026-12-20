import { describe, expect, it } from 'vitest';
import {
  checkCalendar,
  checkCompleteness,
  checkResponsePeriod,
  compareEligibility,
  decimalToCentavos,
  FULL_SEED,
  FULL_SEED_CALENDAR,
  fromPayLines,
  fromStoredPayslip,
  fromSummaryRow,
  isCleanReport,
  pesoAmountToCentavos,
  reconcile,
  RECONCILE_FIELDS,
  type CompletenessInput,
  type PeriodSpec,
  type StoredPayslip,
} from '../src/payroll/reconcile.js';
import type { PayLines, PaySummaryRow, ReconcileRow } from '../src/payroll/types.js';

/** Synthetic values in centavos: the docs' worked example (₱24,000 a month, 1–15 June). */
const WORKED_EXAMPLE: ReconcileRow['values'] = {
  basicPay: 1200000,
  overtimePay: 17241,
  nightPremium: 0,
  holidayPay: 110345,
  lateUndertimeDeduction: 2299,
  absenceDeduction: 110345,
  grossPay: 1214942,
  sss: 60000,
  philhealth: 30000,
  pagibig: 10000,
  withholdingTax: 10986,
  netPay: 1103956,
  lateMinutes: 10,
  undertimeMinutes: 0,
  absentDays: 1,
  overtimeMinutes: 60,
  nightMinutes: 0,
  holidayMinutes: 480,
  reviewDays: 0,
};

function row(employeeId: number, payPeriodId: number, overrides: Partial<ReconcileRow['values']> = {}): ReconcileRow {
  return { employeeId, payPeriodId, values: { ...WORKED_EXAMPLE, ...overrides } };
}

function baseline(): ReconcileRow[] {
  return [row(1, 1), row(2, 1), row(1, 2)];
}

describe('reconcile', () => {
  it('reports a clean match when both sides are identical', () => {
    const report = reconcile(baseline(), baseline());
    expect(report).toEqual({
      compared: 3,
      matched: 3,
      missing: [],
      extra: [],
      duplicates: [],
      differences: [],
      differencesByField: {},
    });
    expect(isCleanReport(report)).toBe(true);
  });

  it('matches regardless of row order', () => {
    const report = reconcile(baseline().reverse(), baseline());
    expect(report.matched).toBe(3);
    expect(isCleanReport(report)).toBe(true);
  });

  it('catches a one-centavo difference in an amount', () => {
    const calculated = [row(1, 1), row(2, 1, { netPay: 1103957 }), row(1, 2)];
    const report = reconcile(calculated, baseline());
    expect(report.compared).toBe(3);
    expect(report.matched).toBe(2);
    expect(report.differences).toEqual([
      { employeeId: 2, payPeriodId: 1, field: 'netPay', calculated: 1103957, stored: 1103956, delta: 1 },
    ]);
    expect(report.differencesByField).toEqual({ netPay: 1 });
    expect(isCleanReport(report)).toBe(false);
  });

  it('reports a negative delta when the calculated amount is lower', () => {
    const report = reconcile([row(1, 1, { sss: 59999 })], [row(1, 1)]);
    expect(report.differences).toEqual([{ employeeId: 1, payPeriodId: 1, field: 'sss', calculated: 59999, stored: 60000, delta: -1 }]);
  });

  it('catches a minute-count difference', () => {
    const report = reconcile([row(1, 1, { lateMinutes: 11 })], [row(1, 1)]);
    expect(report.matched).toBe(0);
    expect(report.differences).toEqual([{ employeeId: 1, payPeriodId: 1, field: 'lateMinutes', calculated: 11, stored: 10, delta: 1 }]);
    expect(report.differencesByField).toEqual({ lateMinutes: 1 });
  });

  it('lists every differing field of one row but counts the row unmatched once', () => {
    const calculated = [row(1, 1, { reviewDays: 1, grossPay: 1214943, basicPay: 1200001 })];
    const report = reconcile(calculated, [row(1, 1)]);
    expect(report.compared).toBe(1);
    expect(report.matched).toBe(0);
    expect(report.differences.map((d) => d.field)).toEqual(['basicPay', 'grossPay', 'reviewDays']);
    expect(report.differencesByField).toEqual({ basicPay: 1, grossPay: 1, reviewDays: 1 });
  });

  it('counts differing rows per field across employees', () => {
    const calculated = [row(1, 1, { withholdingTax: 0 }), row(2, 1, { withholdingTax: 1 }), row(1, 2)];
    const report = reconcile(calculated, baseline());
    expect(report.differencesByField).toEqual({ withholdingTax: 2 });
    expect(report.matched).toBe(1);
  });

  it('reports a stored payslip with no calculated row as missing', () => {
    const report = reconcile([row(1, 1), row(1, 2)], baseline());
    expect(report.missing).toEqual([{ employeeId: 2, payPeriodId: 1 }]);
    expect(report.extra).toEqual([]);
    expect(report.compared).toBe(2);
    expect(report.matched).toBe(2);
    expect(isCleanReport(report)).toBe(false);
  });

  it('reports a calculated row with no stored payslip as extra', () => {
    const report = reconcile([...baseline(), row(3, 1)], baseline());
    expect(report.extra).toEqual([{ employeeId: 3, payPeriodId: 1 }]);
    expect(report.missing).toEqual([]);
    expect(report.compared).toBe(3);
    expect(isCleanReport(report)).toBe(false);
  });

  it('joins on both employee and period, so the same employee in another period does not match', () => {
    const report = reconcile([row(2, 2)], [row(2, 1)]);
    expect(report.compared).toBe(0);
    expect(report.missing).toEqual([{ employeeId: 2, payPeriodId: 1 }]);
    expect(report.extra).toEqual([{ employeeId: 2, payPeriodId: 2 }]);
  });

  it('reports a duplicate on the calculated side', () => {
    const report = reconcile([...baseline(), row(2, 1)], baseline());
    expect(report.duplicates).toEqual([{ side: 'calculated', employeeId: 2, payPeriodId: 1, count: 2 }]);
    expect(report.compared).toBe(3);
    expect(isCleanReport(report)).toBe(false);
  });

  it('reports a duplicate on the stored side', () => {
    const report = reconcile(baseline(), [...baseline(), row(1, 2), row(1, 2)]);
    expect(report.duplicates).toEqual([{ side: 'stored', employeeId: 1, payPeriodId: 2, count: 3 }]);
    expect(report.compared).toBe(3);
    expect(isCleanReport(report)).toBe(false);
  });

  it('handles empty inputs', () => {
    const report = reconcile([], []);
    expect(report.compared).toBe(0);
    expect(isCleanReport(report)).toBe(true);
  });
});

describe('pesoAmountToCentavos', () => {
  it('converts two-decimal pesos exactly, including float artifacts', () => {
    expect(pesoAmountToCentavos(12149.42)).toBe(1214942);
    expect(pesoAmountToCentavos(0.1 + 0.2)).toBe(30);
    expect(pesoAmountToCentavos(-22.99)).toBe(-2299);
    expect(pesoAmountToCentavos(0)).toBe(0);
  });

  it('rejects non-finite input', () => {
    expect(() => pesoAmountToCentavos(Number.NaN)).toThrow();
    expect(() => pesoAmountToCentavos(Number.POSITIVE_INFINITY)).toThrow();
  });
});

describe('decimalToCentavos', () => {
  it('parses numeric(12,2) strings without float arithmetic', () => {
    expect(decimalToCentavos('12149.42')).toBe(1214942);
    expect(decimalToCentavos('937.5')).toBe(93750);
    expect(decimalToCentavos('100')).toBe(10000);
    expect(decimalToCentavos('0.00')).toBe(0);
    expect(decimalToCentavos('-0.01')).toBe(-1);
    expect(decimalToCentavos('-0.00')).toBe(0);
    expect(decimalToCentavos('1e3')).toBe(100000);
  });

  it('accepts a Decimal-like object by its string form', () => {
    expect(decimalToCentavos({ toString: () => '1103.45' })).toBe(110345);
  });

  it('accepts a number', () => {
    expect(decimalToCentavos(172.41)).toBe(17241);
  });

  it('rejects more than two decimals or malformed text', () => {
    expect(() => decimalToCentavos('1.234')).toThrow();
    expect(() => decimalToCentavos('abc')).toThrow();
    expect(() => decimalToCentavos('')).toThrow();
    expect(() => decimalToCentavos('1.5e-3')).toThrow();
  });
});

describe('row builders', () => {
  it('builds a reconcile row from a summary row in pesos', () => {
    const summary: PaySummaryRow = {
      employee: { id: 7, employeeNo: 'E-0007', firstName: 'Test', lastName: 'Person' },
      hoursWorked: 79.83,
      deductibleMinutes: 10,
      taxablePay: 11149.42,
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
      lateMinutes: 10,
      undertimeMinutes: 0,
      absentDays: 1,
      overtimeMinutes: 60,
      nightMinutes: 0,
      holidayMinutes: 480,
      reviewDays: 0,
    };
    expect(fromSummaryRow(summary, 1)).toEqual(row(7, 1));
  });

  it('builds a reconcile row from a stored payslip with decimal strings', () => {
    const stored: StoredPayslip = {
      employeeId: 7,
      payPeriodId: 1,
      basicPay: '12000.00',
      overtimePay: '172.41',
      nightPremium: '0.00',
      holidayPay: { toString: () => '1103.45' },
      lateUndertimeDeduction: '22.99',
      absenceDeduction: '1103.45',
      grossPay: '12149.42',
      sss: '600.00',
      philhealth: '300.00',
      pagibig: '100.00',
      withholdingTax: '109.86',
      netPay: '11039.56',
      lateMinutes: 10,
      undertimeMinutes: 0,
      absentDays: 1,
      overtimeMinutes: 60,
      nightMinutes: 0,
      holidayMinutes: 480,
      reviewDays: 0,
    };
    expect(fromStoredPayslip(stored)).toEqual(row(7, 1));
  });

  it('builds a reconcile row from calculator pay lines in bigint centavos', () => {
    const lines: PayLines = {
      basicPay: 1200000n,
      overtimePay: 17241n,
      nightPremium: 0n,
      holidayPay: 110345n,
      lateUndertimeDeduction: 2299n,
      absenceDeduction: 110345n,
      grossPay: 1214942n,
      sss: 60000n,
      philhealth: 30000n,
      pagibig: 10000n,
      taxablePay: 1114942n,
      withholdingTax: 10986n,
      netPay: 1103956n,
      workedMinutes: 4790,
      deductibleMinutes: 10,
      lateMinutes: 10,
      undertimeMinutes: 0,
      absentDays: 1,
      overtimeMinutes: 60,
      nightMinutes: 0,
      holidayMinutes: 480,
      reviewDays: 0,
    };
    expect(fromPayLines(lines, 7, 1)).toEqual(row(7, 1));
  });

  it('rejects a non-integer count', () => {
    const lines = { ...fromPayLinesInput(), lateMinutes: 1.5 };
    expect(() => fromPayLines(lines, 1, 1)).toThrow(/lateMinutes/);
  });
});

function fromPayLinesInput(): PayLines {
  return {
    basicPay: 0n,
    overtimePay: 0n,
    nightPremium: 0n,
    holidayPay: 0n,
    lateUndertimeDeduction: 0n,
    absenceDeduction: 0n,
    grossPay: 0n,
    sss: 0n,
    philhealth: 0n,
    pagibig: 0n,
    taxablePay: 0n,
    withholdingTax: 0n,
    netPay: 0n,
    workedMinutes: 0,
    deductibleMinutes: 0,
    lateMinutes: 0,
    undertimeMinutes: 0,
    absentDays: 0,
    overtimeMinutes: 0,
    nightMinutes: 0,
    holidayMinutes: 0,
    reviewDays: 0,
  };
}

describe('checkCompleteness', () => {
  /** A complete synthetic run: 8 closed periods holding 775 payslips, 4 open periods with rows and no payslips. */
  function complete(): CompletenessInput {
    return {
      closedPeriods: [1, 2, 3, 4, 5, 6, 7, 8],
      storedPayslips: 775,
      openPeriods: [
        { id: 9, rows: 98, stored: 0 },
        { id: 10, rows: 98, stored: 0 },
        { id: 11, rows: 97, stored: 0 },
        { id: 12, rows: 97, stored: 0 },
      ],
    };
  }

  it('expects the full seed: 8 closed periods, 775 payslips, 4 open periods', () => {
    expect(FULL_SEED).toEqual({ closedPeriods: 8, storedPayslips: 775, openPeriods: 4 });
  });

  it('passes a complete run', () => {
    expect(checkCompleteness(complete(), FULL_SEED)).toEqual([]);
  });

  it('fails when a closed period is missing', () => {
    const input = { ...complete(), closedPeriods: [1, 2, 3, 4, 5, 6, 7] };
    expect(checkCompleteness(input, FULL_SEED)).toEqual(['expected 8 closed periods, checked 7']);
  });

  it('fails when only one closed period was checked, as in a run filtered to period 1', () => {
    const input = { closedPeriods: [1], storedPayslips: 96, openPeriods: [] };
    expect(checkCompleteness(input, FULL_SEED)).toEqual([
      'expected 8 closed periods, checked 1',
      'expected 775 stored payslips, compared 96',
      'expected 4 open periods, checked 0',
    ]);
  });

  it('fails when stored payslip rows are missing', () => {
    const input = { ...complete(), storedPayslips: 774 };
    expect(checkCompleteness(input, FULL_SEED)).toEqual(['expected 775 stored payslips, compared 774']);
  });

  it('fails when an open period is missing', () => {
    const input = { ...complete(), openPeriods: complete().openPeriods.slice(0, 3) };
    expect(checkCompleteness(input, FULL_SEED)).toEqual(['expected 4 open periods, checked 3']);
  });

  it('fails when an open period returned no rows', () => {
    const input = complete();
    input.openPeriods[1] = { id: 10, rows: 0, stored: 0 };
    expect(checkCompleteness(input, FULL_SEED)).toEqual(['open period 10 returned no rows']);
  });

  it('fails when an open period already has stored payslips', () => {
    const input = complete();
    input.openPeriods[3] = { id: 12, rows: 97, stored: 2 };
    expect(checkCompleteness(input, FULL_SEED)).toEqual(['open period 12 has 2 stored payslips']);
  });

  it('fails when a period id is checked twice', () => {
    const input = { ...complete(), closedPeriods: [1, 2, 3, 4, 5, 6, 7, 7] };
    expect(checkCompleteness(input, FULL_SEED)).toEqual(['period 7 was checked more than once']);
  });
});

describe('compareEligibility', () => {
  it('passes when the returned employees are exactly the eligible ones, in any order', () => {
    expect(compareEligibility(9, [3, 1, 2], [1, 2, 3])).toEqual([]);
  });

  it('reports eligible employees that were not returned', () => {
    expect(compareEligibility(9, [1, 3], [1, 2, 3, 4])).toEqual(['period 9: eligible but not returned: 2, 4']);
  });

  it('reports returned employees that are not eligible', () => {
    expect(compareEligibility(10, [1, 2, 5], [1, 2])).toEqual(['period 10: returned but not eligible: 5']);
  });

  it('reports a duplicated returned employee', () => {
    expect(compareEligibility(11, [1, 2, 2], [1, 2])).toEqual(['period 11: returned more than once: 2']);
  });
});

describe('checkCalendar', () => {
  /**
   * Written out by hand from docs/payroll-rules.md: two periods a month (1st–15th and
   * 16th–last day), pay day 5 days after the end, June–September closed, October–November open.
   */
  function calendar(): PeriodSpec[] {
    return [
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
  }

  it('expects the documented calendar, consistent with the full-seed counts', () => {
    expect(FULL_SEED_CALENDAR).toEqual(calendar());
    expect(FULL_SEED_CALENDAR.filter((p) => p.status === 'closed')).toHaveLength(FULL_SEED.closedPeriods);
    expect(FULL_SEED_CALENDAR.filter((p) => p.status === 'open')).toHaveLength(FULL_SEED.openPeriods);
  });

  it('passes the documented calendar in any row order', () => {
    expect(checkCalendar(calendar().reverse(), FULL_SEED_CALENDAR)).toEqual([]);
  });

  it('fails when the second half of November is replaced by a copy of the first half under id 12', () => {
    const periods = calendar();
    periods[11] = { ...periods[10], id: 12 };
    expect(checkCalendar(periods, FULL_SEED_CALENDAR)).toEqual([
      'period 12: startDate 2026-11-01, expected 2026-11-16',
      'period 12: endDate 2026-11-15, expected 2026-11-30',
      'period 12: payDate 2026-11-20, expected 2026-12-05',
      'periods 11 and 12 have the same date range 2026-11-01..2026-11-15',
    ]);
  });

  it('fails on a wrong status', () => {
    const periods = calendar();
    periods[8] = { ...periods[8], status: 'closed' };
    expect(checkCalendar(periods, FULL_SEED_CALENDAR)).toEqual(['period 9: status closed, expected open']);
  });

  it('fails on a shifted end date, which also overlaps the next period', () => {
    const periods = calendar();
    periods[3] = { ...periods[3], endDate: '2026-08-01' };
    expect(checkCalendar(periods, FULL_SEED_CALENDAR)).toEqual([
      'period 4: endDate 2026-08-01, expected 2026-07-31',
      'period 4 (2026-07-16..2026-08-01) overlaps period 5 (2026-08-01..2026-08-15)',
    ]);
  });

  it('fails on a gap between periods', () => {
    const periods = calendar();
    periods[5] = { ...periods[5], startDate: '2026-08-17' };
    expect(checkCalendar(periods, FULL_SEED_CALENDAR)).toEqual([
      'period 6: startDate 2026-08-17, expected 2026-08-16',
      'gap between period 5 (ends 2026-08-15) and period 6 (starts 2026-08-17)',
    ]);
  });

  it('fails on a missing period', () => {
    const periods = calendar().filter((p) => p.id !== 7);
    expect(checkCalendar(periods, FULL_SEED_CALENDAR)).toEqual([
      'period 7 is missing',
      'gap between period 6 (ends 2026-08-31) and period 8 (starts 2026-09-16)',
    ]);
  });

  it('fails on an extra period', () => {
    const periods = [...calendar(), { id: 13, startDate: '2026-12-01', endDate: '2026-12-15', payDate: '2026-12-20', status: 'open' }];
    expect(checkCalendar(periods, FULL_SEED_CALENDAR)).toEqual(['period 13 is not in the expected calendar']);
  });

  it('fails on a duplicated id', () => {
    const periods = [...calendar(), calendar()[0]];
    expect(checkCalendar(periods, FULL_SEED_CALENDAR)[0]).toBe('period 1 appears 2 times');
  });

  it('fails when ids are not in date order', () => {
    const periods = calendar();
    periods[0] = { ...calendar()[1], id: 1 };
    periods[1] = { ...calendar()[0], id: 2 };
    expect(checkCalendar(periods, FULL_SEED_CALENDAR)).toContain('period ids are not in date order: 2 starts before 1');
  });
});

describe('checkResponsePeriod', () => {
  /** Period 12 as documented in docs/payroll-rules.md, written out independently of FULL_SEED_CALENDAR. */
  const nov16: PeriodSpec = { id: 12, startDate: '2026-11-16', endDate: '2026-11-30', payDate: '2026-12-05', status: 'open' };

  it('passes a response period that matches the expected period', () => {
    expect(checkResponsePeriod({ ...nov16 }, nov16)).toEqual([]);
  });

  it('checks against FULL_SEED_CALENDAR entries', () => {
    expect(checkResponsePeriod({ ...nov16 }, FULL_SEED_CALENDAR[11])).toEqual([]);
  });

  it("fails when period 12's response carries period 11's dates", () => {
    const response = { id: 12, startDate: '2026-11-01', endDate: '2026-11-15', payDate: '2026-11-20', status: 'open' };
    expect(checkResponsePeriod(response, nov16)).toEqual([
      'response for period 12: startDate 2026-11-01, expected 2026-11-16',
      'response for period 12: endDate 2026-11-15, expected 2026-11-30',
      'response for period 12: payDate 2026-11-20, expected 2026-12-05',
    ]);
  });

  it('fails on a wrong status', () => {
    expect(checkResponsePeriod({ ...nov16, status: 'closed' }, nov16)).toEqual(['response for period 12: status closed, expected open']);
  });

  it('fails on a wrong pay date', () => {
    expect(checkResponsePeriod({ ...nov16, payDate: '2026-12-04' }, nov16)).toEqual([
      'response for period 12: payDate 2026-12-04, expected 2026-12-05',
    ]);
  });

  it('fails on a wrong id', () => {
    expect(checkResponsePeriod({ ...nov16, id: 11 }, nov16)).toEqual(['response for period 12: id 11, expected 12']);
  });

  it('fails when the period object is missing or malformed', () => {
    for (const period of [undefined, null, [], '2026-11-16']) {
      expect(checkResponsePeriod(period, nov16)).toEqual(['response for period 12: missing or invalid period object']);
    }
  });

  it('fails when a period field is missing or has the wrong type', () => {
    const { id, startDate, endDate, status } = nov16;
    expect(checkResponsePeriod({ id: String(id), startDate, endDate, status }, nov16)).toEqual([
      'response for period 12: id (missing or invalid), expected 12',
      'response for period 12: payDate (missing or invalid), expected 2026-12-05',
    ]);
  });

  it('fails when there is no expected period for the id', () => {
    expect(checkResponsePeriod({ ...nov16, id: 13 }, undefined)).toEqual(['response for period 13: not in the expected calendar']);
  });
});

describe('deductibleMinutes stays out of the payslip comparison', () => {
  it('is not a reconciled field, because payslips has no such column', () => {
    expect(RECONCILE_FIELDS).not.toContain('deductibleMinutes');
  });

  it('is dropped from a summary row, so raw late and undertime still decide the match', () => {
    const summary: PaySummaryRow = {
      employee: { id: 7, employeeNo: 'E-0007', firstName: 'Test', lastName: 'Person' },
      hoursWorked: 72.5,
      deductibleMinutes: 450, // differs from lateMinutes + undertimeMinutes (510) across the break
      taxablePay: 9965.52,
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
      lateMinutes: 180,
      undertimeMinutes: 330,
      absentDays: 0,
      overtimeMinutes: 0,
      nightMinutes: 0,
      holidayMinutes: 0,
      reviewDays: 0,
    };
    const built = fromSummaryRow(summary, 1);
    expect(Object.keys(built.values)).not.toContain('deductibleMinutes');
    expect(Object.keys(built.values).sort()).toEqual([...RECONCILE_FIELDS].sort());
    expect(built.values.lateMinutes).toBe(180);
    expect(built.values.undertimeMinutes).toBe(330);
    expect(fromSummaryRow({ ...summary, deductibleMinutes: 0 }, 1)).toEqual(built);
  });
});
