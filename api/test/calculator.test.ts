import { describe, expect, it } from 'vitest';
import { calculatePeriodPay, computeWithholdingTax } from '../src/payroll/calculator.js';
import type {
  DayInput,
  EmployeePeriodInput,
  HolidayType,
  LeaveKind,
  LogEntry,
  OvertimeEntry,
  PayrollSettings,
  ShiftTimes,
} from '../src/payroll/types.js';

// Mirrors docs/payroll-rules.md and the payroll_settings seed rows. Built by hand so the
// calculator tests don't depend on the settings parser.
const r = (num: bigint, den: bigint = 1n) => ({ num, den });
const SETTINGS: PayrollSettings = {
  workdaysPerYear: 261,
  paidHoursPerDay: 8,
  sss: { rate: r(5n, 100n), monthlySalaryCapCentavos: 3500000n },
  philhealth: { rate: r(25n, 1000n), monthlySalaryFloorCentavos: 1000000n, monthlySalaryCeilingCentavos: 10000000n },
  pagibigPerPeriodCentavos: 10000n,
  withholdingTax: [
    { overCentavos: 0n, baseTaxCentavos: 0n, rate: r(0n) },
    { overCentavos: 1041700n, baseTaxCentavos: 0n, rate: r(15n, 100n) },
    { overCentavos: 1666700n, baseTaxCentavos: 93750n, rate: r(20n, 100n) },
    { overCentavos: 3333300n, baseTaxCentavos: 427070n, rate: r(25n, 100n) },
    { overCentavos: 8333300n, baseTaxCentavos: 1677070n, rate: r(30n, 100n) },
    { overCentavos: 33333300n, baseTaxCentavos: 9177070n, rate: r(35n, 100n) },
  ],
  overtimeMultipliers: { regularDay: r(125n, 100n), restDayOrSpecialDay: r(169n, 100n), regularHoliday: r(26n, 10n) },
  nightPremium: { rate: r(1n, 10n), from: '22:00', to: '06:00' },
  holidayPremium: { regularHoliday: r(1n), specialDay: r(3n, 10n) },
};

const DAY_SHIFT: ShiftTimes = { start: '09:00:00', end: '18:00:00', breakStart: '13:00:00', breakMinutes: 60 };
const MID_SHIFT: ShiftTimes = { start: '13:00:00', end: '22:00:00', breakStart: '17:00:00', breakMinutes: 60 };
const NIGHT_SHIFT: ShiftTimes = { start: '22:00:00', end: '07:00:00', breakStart: '02:00:00', breakMinutes: 60 };

const SAT = 6;
const SUN = 0;
const WED = 3;
const THU = 4;

interface PeriodOptions {
  /** JavaScript weekdays, 0 = Sunday. */
  restDays?: number[];
  shift?: ShiftTimes;
  holidays?: Record<string, HolidayType>;
  leave?: Record<string, LeaveKind>;
  hire?: string;
  end?: string;
}

function period(from: string, to: string, options: PeriodOptions = {}): DayInput[] {
  const { restDays = [SAT, SUN], shift = DAY_SHIFT, holidays = {}, leave = {}, hire, end } = options;
  const days: DayInput[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    days.push({
      date,
      employed: (!hire || date >= hire) && (!end || date <= end),
      restDay: restDays.includes(new Date(t).getUTCDay()),
      shift,
      holiday: holidays[date] ?? null,
      leave: leave[date] ?? null,
    });
  }
  return days;
}

/** A Manila timestamp. */
const at = (date: string, time: string) => new Date(`${date}T${time}:00+08:00`);

function log(shiftDate: string, timeIn: string, timeOut: string | null, outDate = shiftDate): LogEntry {
  return { shiftDate, timeIn: at(shiftDate, timeIn), timeOut: timeOut === null ? null : at(outDate, timeOut) };
}

function ot(shiftDate: string, startAt: string, endAt: string, status = 'approved', endDate = shiftDate): OvertimeEntry {
  return { shiftDate, startAt: at(shiftDate, startAt), endAt: at(endDate, endAt), status };
}

/** On-time 09:00–18:00 logs for every employed workday. */
function onTime(days: DayInput[]): LogEntry[] {
  return days.filter((d) => d.employed && !d.restDay).map((d) => log(d.date, '09:00', '18:00'));
}

function input(monthlySalaryCentavos: bigint, days: DayInput[], logs: LogEntry[], overtime: OvertimeEntry[] = []): EmployeePeriodInput {
  return { monthlySalaryCentavos, days, logs, overtime };
}

/** One workday with the given shift, for isolated rule checks. */
function oneDay(date: string, overrides: Partial<DayInput> = {}): DayInput[] {
  return [{ date, employed: true, restDay: false, shift: DAY_SHIFT, holiday: null, leave: null, ...overrides }];
}

const SALARY_24K = 2400000n;

describe('calculatePeriodPay: docs worked example (₱24,000, 1–15 June 2026)', () => {
  const days = period('2026-06-01', '2026-06-15', { holidays: { '2026-06-12': 'regular' } });
  const logs = onTime(days)
    .filter((l) => l.shiftDate !== '2026-06-04')
    .map((l) => {
      if (l.shiftDate === '2026-06-02') return log('2026-06-02', '09:10', '18:00');
      if (l.shiftDate === '2026-06-03') return log('2026-06-03', '09:00', '19:00');
      return l;
    });
  const pay = calculatePeriodPay(input(SALARY_24K, days, logs, [ot('2026-06-03', '18:00', '19:30')]), SETTINGS);

  it('matches every amount line in the docs table', () => {
    expect(pay).toMatchObject({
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
    });
  });

  it('reports the minute and day counts', () => {
    expect(pay).toMatchObject({
      workedMinutes: 10 * 480 - 10,
      lateMinutes: 10,
      undertimeMinutes: 0,
      absentDays: 1,
      overtimeMinutes: 60,
      nightMinutes: 0,
      holidayMinutes: 480,
      reviewDays: 0,
    });
  });
});

describe('calculatePeriodPay: shift intervals', () => {
  it('pays a complete 22:00–07:00 night shift as 480 minutes with 420 night minutes', () => {
    const pay = calculatePeriodPay(
      input(SALARY_24K, oneDay('2026-06-03', { shift: NIGHT_SHIFT }), [log('2026-06-03', '22:00', '07:00', '2026-06-04')]),
      SETTINGS,
    );
    expect(pay.workedMinutes).toBe(480);
    expect(pay.nightMinutes).toBe(420); // 22:00–06:00 minus the 02:00–03:00 break
    expect(pay.lateMinutes).toBe(0);
    expect(pay.undertimeMinutes).toBe(0);
    // 420 × 2.29885… × 10% = ₱96.55
    expect(pay.nightPremium).toBe(9655n);
  });

  it('counts late and undertime on a night shift across midnight', () => {
    const pay = calculatePeriodPay(
      input(SALARY_24K, oneDay('2026-06-03', { shift: NIGHT_SHIFT }), [log('2026-06-03', '22:05', '06:30', '2026-06-04')]),
      SETTINGS,
    );
    expect(pay.lateMinutes).toBe(5);
    expect(pay.undertimeMinutes).toBe(30);
    expect(pay.workedMinutes).toBe(480 - 35);
    expect(pay.nightMinutes).toBe(415);
  });

  it('deducts late and undertime minutes and excludes the unpaid break', () => {
    const pay = calculatePeriodPay(input(SALARY_24K, oneDay('2026-06-03'), [log('2026-06-03', '09:10', '17:00')]), SETTINGS);
    expect(pay.lateMinutes).toBe(10);
    expect(pay.undertimeMinutes).toBe(60);
    expect(pay.workedMinutes).toBe(410);
    // 70 × 2.29885… = ₱160.92
    expect(pay.lateUndertimeDeduction).toBe(16092n);
  });

  it('does not pay early clock-in without approved overtime', () => {
    const pay = calculatePeriodPay(input(SALARY_24K, oneDay('2026-06-03'), [log('2026-06-03', '08:30', '18:00')]), SETTINGS);
    expect(pay.workedMinutes).toBe(480);
    expect(pay.lateMinutes).toBe(0);
    expect(pay.overtimeMinutes).toBe(0);
  });

  it('counts a missing time out to the scheduled end with no undertime and one review day', () => {
    const pay = calculatePeriodPay(
      input(SALARY_24K, oneDay('2026-06-03'), [log('2026-06-03', '09:00', null)], [ot('2026-06-03', '18:00', '19:00')]),
      SETTINGS,
    );
    expect(pay.workedMinutes).toBe(480);
    expect(pay.undertimeMinutes).toBe(0);
    expect(pay.lateUndertimeDeduction).toBe(0n);
    expect(pay.reviewDays).toBe(1);
    // The clocked-in interval ends at the scheduled end, so the request overlaps nothing.
    expect(pay.overtimeMinutes).toBe(0);
  });
});

describe('calculatePeriodPay: overtime', () => {
  const day = '2026-06-03';

  it.each(['cancelled', 'pending', 'rejected'])('pays nothing for %s overtime', (status) => {
    const pay = calculatePeriodPay(
      input(SALARY_24K, oneDay(day), [log(day, '09:00', '20:00')], [ot(day, '18:00', '20:00', status)]),
      SETTINGS,
    );
    expect(pay.overtimeMinutes).toBe(0);
    expect(pay.overtimePay).toBe(0n);
  });

  it('pays approved overtime only where it overlaps the time clocked in', () => {
    const pay = calculatePeriodPay(
      input(SALARY_24K, oneDay(day), [log(day, '09:00', '19:00')], [ot(day, '18:00', '19:30')]),
      SETTINGS,
    );
    expect(pay.overtimeMinutes).toBe(60);
    expect(pay.overtimePay).toBe(17241n); // 60 × 2.29885… × 125%
  });

  it('pays early overtime from time in, excluding the scheduled shift', () => {
    const pay = calculatePeriodPay(
      input(SALARY_24K, oneDay(day), [log(day, '08:52', '18:00')], [ot(day, '07:30', '09:00')]),
      SETTINGS,
    );
    expect(pay.overtimeMinutes).toBe(8);
    expect(pay.overtimePay).toBe(2299n); // 8 × 2.29885… × 125% = ₱22.99
  });

  it('does not count overtime inside the scheduled shift on a workday', () => {
    const pay = calculatePeriodPay(
      input(SALARY_24K, oneDay(day), [log(day, '09:00', '18:00')], [ot(day, '16:00', '18:00')]),
      SETTINGS,
    );
    expect(pay.overtimeMinutes).toBe(0);
  });

  it('does not double count overlapping approved requests', () => {
    const pay = calculatePeriodPay(
      input(SALARY_24K, oneDay(day), [log(day, '09:00', '20:00')], [ot(day, '18:00', '19:30'), ot(day, '19:00', '20:00')]),
      SETTINGS,
    );
    expect(pay.overtimeMinutes).toBe(120);
  });

  it('pays the night premium on overtime after 22:00', () => {
    const pay = calculatePeriodPay(
      input(SALARY_24K, oneDay(day, { shift: MID_SHIFT }), [log(day, '13:00', '23:30')], [ot(day, '22:00', '23:30')]),
      SETTINGS,
    );
    expect(pay.overtimeMinutes).toBe(90);
    expect(pay.nightMinutes).toBe(90);
    expect(pay.overtimePay).toBe(25862n); // 90 × 2.29885… × 125%
    expect(pay.nightPremium).toBe(2069n); // 90 × 2.29885… × 10%
  });

  it('pays all clocked rest-day overtime at 169% and nothing else for the rest day', () => {
    const sat = '2026-06-06';
    const pay = calculatePeriodPay(
      input(SALARY_24K, oneDay(sat, { restDay: true }), [log(sat, '09:00', '13:00')], [ot(sat, '09:00', '14:00')]),
      SETTINGS,
    );
    expect(pay.overtimeMinutes).toBe(240);
    expect(pay.overtimePay).toBe(93241n); // 240 × 2.29885… × 169%
    expect(pay.workedMinutes).toBe(0);
    expect(pay.absentDays).toBe(0);
    expect(pay.lateMinutes).toBe(0);
  });

  it('pays a rest-day log with no approved overtime nothing', () => {
    const sat = '2026-06-06';
    const pay = calculatePeriodPay(input(SALARY_24K, oneDay(sat, { restDay: true }), [log(sat, '09:00', '18:00')]), SETTINGS);
    expect(pay.workedMinutes).toBe(0);
    expect(pay.overtimePay).toBe(0n);
    expect(pay.basicPay).toBe(1200000n);
  });

  it('pays overtime on a regular holiday that falls on a rest day at 260% with no holiday premium', () => {
    const pay = calculatePeriodPay(
      input(
        SALARY_24K,
        period('2026-06-08', '2026-06-14', { restDays: [SAT, SUN, 5], holidays: { '2026-06-12': 'regular' } }),
        [...['08', '09', '10', '11'].map((d) => log(`2026-06-${d}`, '09:00', '18:00')), log('2026-06-12', '09:00', '13:00')],
        [ot('2026-06-12', '09:00', '13:00')],
      ),
      SETTINGS,
    );
    expect(pay.overtimeMinutes).toBe(240);
    expect(pay.overtimePay).toBe(143448n); // 240 × 2.29885… × 260%
    expect(pay.holidayPay).toBe(0n);
    expect(pay.holidayMinutes).toBe(0);
  });

  it('pays overtime on a special day at 169% and on a regular holiday workday at 260%', () => {
    const special = calculatePeriodPay(
      input(SALARY_24K, oneDay('2026-08-21', { holiday: 'special' }), [log('2026-08-21', '09:00', '19:00')], [ot('2026-08-21', '18:00', '19:00')]),
      SETTINGS,
    );
    expect(special.overtimePay).toBe(23310n); // 60 × 2.29885… × 169% = 233.10
    const regular = calculatePeriodPay(
      input(SALARY_24K, oneDay('2026-08-31', { holiday: 'regular' }), [log('2026-08-31', '09:00', '19:00')], [ot('2026-08-31', '18:00', '19:00')]),
      SETTINGS,
    );
    expect(regular.overtimePay).toBe(35862n); // 60 × 2.29885… × 260% = 358.62
  });
});

describe('calculatePeriodPay: holidays, leave and absences', () => {
  it('pays 30% of the per-minute rate for each minute worked on a special day', () => {
    const pay = calculatePeriodPay(input(SALARY_24K, oneDay('2026-08-21', { holiday: 'special' }), [log('2026-08-21', '09:00', '18:00')]), SETTINGS);
    expect(pay.holidayMinutes).toBe(480);
    expect(pay.holidayPay).toBe(33103n); // 480 × 2.29885… × 30%
  });

  it('applies no late or undertime deduction on a holiday', () => {
    const pay = calculatePeriodPay(input(SALARY_24K, oneDay('2026-08-21', { holiday: 'special' }), [log('2026-08-21', '09:30', '17:30')]), SETTINGS);
    expect(pay.lateMinutes).toBe(0);
    expect(pay.undertimeMinutes).toBe(0);
    expect(pay.lateUndertimeDeduction).toBe(0n);
    expect(pay.holidayMinutes).toBe(420);
    expect(pay.holidayPay).toBe(28966n); // 420 × 2.29885… × 30% = 289.655… → 289.66
  });

  it('never counts a holiday as an absence', () => {
    for (const holiday of ['regular', 'special'] as const) {
      const pay = calculatePeriodPay(input(SALARY_24K, oneDay('2026-06-12', { holiday }), []), SETTINGS);
      expect(pay.absentDays).toBe(0);
      expect(pay.absenceDeduction).toBe(0n);
      expect(pay.holidayPay).toBe(0n);
    }
  });

  it('counts approved unpaid leave as an absence', () => {
    const pay = calculatePeriodPay(input(SALARY_24K, oneDay('2026-06-03', { leave: 'unpaid' }), []), SETTINGS);
    expect(pay.absentDays).toBe(1);
    expect(pay.absenceDeduction).toBe(110345n); // 24,000 × 12 ÷ 261
  });

  it('does not count paid leave as an absence', () => {
    const pay = calculatePeriodPay(input(SALARY_24K, oneDay('2026-06-03', { leave: 'paid' }), []), SETTINGS);
    expect(pay.absentDays).toBe(0);
    expect(pay.absenceDeduction).toBe(0n);
  });

  it('does not count a rest day without a log as an absence', () => {
    const pay = calculatePeriodPay(input(SALARY_24K, oneDay('2026-06-06', { restDay: true }), []), SETTINGS);
    expect(pay.absentDays).toBe(0);
  });
});

describe('calculatePeriodPay: joining or leaving mid-period (₱22,000, 1–15 July 2026, Wed/Thu off)', () => {
  const salary = 2200000n;

  it('prorates basic pay for a hire on 6 July and ignores days before hire', () => {
    const days = period('2026-07-01', '2026-07-15', { restDays: [WED, THU], hire: '2026-07-06' });
    const pay = calculatePeriodPay(input(salary, days, onTime(days)), SETTINGS);
    // 11,000 × 7 employed workdays ÷ 10 scheduled workdays
    expect(pay.basicPay).toBe(770000n);
    expect(pay.absentDays).toBe(0);
    expect(pay.sss).toBe(55000n);
    expect(pay.philhealth).toBe(27500n);
    expect(pay.pagibig).toBe(10000n);
  });

  it('prorates basic pay for a departure on 10 July and ignores logs, overtime and absences after it', () => {
    const days = period('2026-07-01', '2026-07-15', { restDays: [WED, THU], end: '2026-07-10' });
    const logs = [...onTime(days), log('2026-07-13', '09:00', '20:00')];
    const pay = calculatePeriodPay(input(salary, days, logs, [ot('2026-07-13', '18:00', '20:00')]), SETTINGS);
    // 11,000 × 6 employed workdays (3, 4, 5, 6, 7, 10) ÷ 10
    expect(pay.basicPay).toBe(660000n);
    expect(pay.absentDays).toBe(0);
    expect(pay.overtimeMinutes).toBe(0);
    expect(pay.workedMinutes).toBe(6 * 480);
  });
});

describe('calculatePeriodPay: contributions', () => {
  const fullPeriod = (salary: bigint) => {
    const days = period('2026-06-16', '2026-06-30');
    return calculatePeriodPay(input(salary, days, onTime(days)), SETTINGS);
  };

  it('caps the SSS salary at ₱35,000', () => {
    expect(fullPeriod(5000000n).sss).toBe(87500n);
    expect(fullPeriod(3500000n).sss).toBe(87500n);
  });

  it('applies the PhilHealth floor of ₱10,000 and ceiling of ₱100,000', () => {
    expect(fullPeriod(800000n).philhealth).toBe(12500n);
    expect(fullPeriod(18000000n).philhealth).toBe(125000n);
    expect(fullPeriod(2400000n).philhealth).toBe(30000n);
  });

  it('deducts ₱100 Pag-IBIG and computes net from the rounded lines', () => {
    const pay = fullPeriod(2400000n);
    expect(pay.pagibig).toBe(10000n);
    // taxable 12,000 − 600 − 300 − 100 = 11,000; tax 15% × 583 = 87.45
    expect(pay.taxablePay).toBe(1100000n);
    expect(pay.withholdingTax).toBe(8745n);
    expect(pay.netPay).toBe(1091255n);
  });

  it('withholds no tax below the first bracket or on negative taxable pay', () => {
    expect(fullPeriod(2000000n).withholdingTax).toBe(0n);
    const days = period('2026-06-16', '2026-06-30');
    const allAbsent = calculatePeriodPay(input(1000000n, days, []), SETTINGS);
    expect(allAbsent.absentDays).toBe(11);
    expect(allAbsent.taxablePay < 0n).toBe(true);
    expect(allAbsent.withholdingTax).toBe(0n);
  });
});

describe('computeWithholdingTax', () => {
  const brackets = SETTINGS.withholdingTax;

  it.each([
    [-100n, 0n],
    [0n, 0n],
    [1041699n, 0n],
    [1041700n, 0n],
    [1041800n, 15n], // 15% × ₱1.00 = ₱0.15
    [1666699n, 93750n], // 15% × 6,249.99 = 937.4985 → 937.50
    [1666700n, 93750n],
    [1666701n, 93750n], // 937.50 + 20% × 0.01 = 937.502
    [3333300n, 427070n],
    [8333300n, 1677070n],
    [33333300n, 9177070n],
    [33343300n, 9180570n], // 91,770.70 + 35% × ₱100
  ])('taxable %i centavos → tax %i centavos', (taxable, tax) => {
    expect(computeWithholdingTax(taxable, brackets)).toBe(tax);
  });
});

describe('calculatePeriodPay: rounding', () => {
  it('rounds an exact half centavo up, once per line', () => {
    // ₱24,064.20: one minute costs 2,406,420 ÷ 10,440 = 230.5 centavos.
    const pay = calculatePeriodPay(input(2406420n, oneDay('2026-06-03'), [log('2026-06-03', '09:01', '18:00')]), SETTINGS);
    expect(pay.lateUndertimeDeduction).toBe(231n);
  });

  it('rounds half of an odd-centavo salary up', () => {
    const pay = calculatePeriodPay(input(2000001n, oneDay('2026-06-03'), [log('2026-06-03', '09:00', '18:00')]), SETTINGS);
    expect(pay.basicPay).toBe(1000001n);
  });

  it('sums rounded lines for gross pay instead of rounding the exact total', () => {
    // Two lines that each end in .5 centavos. Their exact sum is whole, so rounding the exact
    // total would give one centavo less than the sum of the rounded lines.
    const days = [...oneDay('2026-06-03'), ...oneDay('2026-06-04', { holiday: 'regular' })];
    const logs = [log('2026-06-03', '09:00', '18:04'), log('2026-06-04', '09:00', '09:01')];
    const pay = calculatePeriodPay(input(2406420n, days, logs, [ot('2026-06-03', '18:00', '18:04')]), SETTINGS);
    expect(pay.basicPay).toBe(1203210n);
    expect(pay.overtimePay).toBe(1153n); // 4 × 230.5 × 125% = 1,152.5
    expect(pay.holidayPay).toBe(231n); // 1 × 230.5
    expect(pay.lateUndertimeDeduction).toBe(0n);
    expect(pay.grossPay).toBe(1204594n); // exact total 1,204,593
  });
});

describe('calculatePeriodPay: attendance edge cases', () => {
  const day = '2026-06-03';
  /** A Manila timestamp with seconds. */
  const atSeconds = (date: string, time: string) => new Date(`${date}T${time}+08:00`);

  it('pays split logs on one shift date as the union of their punches, not the gap, and flags the day', () => {
    const pay = calculatePeriodPay(
      input(SALARY_24K, oneDay(day), [log(day, '13:00', '18:00'), log(day, '09:00', '12:00')]),
      SETTINGS,
    );
    // 09:00–12:00 (180) + 14:00–18:00 (240, after the 13:00–14:00 break). The 12:00–13:00 gap is not paid.
    expect(pay.workedMinutes).toBe(420);
    expect(pay.lateMinutes).toBe(0);
    expect(pay.undertimeMinutes).toBe(0);
    expect(pay.deductibleMinutes).toBe(60); // the gap
    expect(pay.absentDays).toBe(0);
    expect(pay.reviewDays).toBe(1);
  });

  it('imputes the scheduled end only for the split log that has no time out, flagging the day once', () => {
    const pay = calculatePeriodPay(
      input(SALARY_24K, oneDay(day), [log(day, '09:00', '12:00'), log(day, '13:00', null)], [ot(day, '18:00', '19:00')]),
      SETTINGS,
    );
    // 09:00–12:00 (180) + 13:00–18:00 imputed, minus the break (240). The 12:00–13:00 gap is not paid.
    expect(pay.workedMinutes).toBe(420);
    expect(pay.undertimeMinutes).toBe(0);
    expect(pay.deductibleMinutes).toBe(60); // the gap
    expect(pay.overtimeMinutes).toBe(0);
    expect(pay.reviewDays).toBe(1);
  });

  it('counts a logged workday under approved unpaid leave as an absence and flags it for review', () => {
    const pay = calculatePeriodPay(input(SALARY_24K, oneDay(day, { leave: 'unpaid' }), [log(day, '09:00', '18:00')]), SETTINGS);
    expect(pay.absentDays).toBe(1);
    expect(pay.absenceDeduction).toBe(110345n); // 24,000 × 12 ÷ 261
    expect(pay.workedMinutes).toBe(0);
    expect(pay.lateMinutes).toBe(0);
    expect(pay.undertimeMinutes).toBe(0);
    expect(pay.reviewDays).toBe(1);
  });

  it('pays a logged unpaid-leave day exactly like one with no log, apart from the review flag', () => {
    const days = period('2026-06-01', '2026-06-15', { leave: { [day]: 'unpaid' } });
    const others = onTime(days).filter((l) => l.shiftDate !== day);
    const withoutLog = calculatePeriodPay(input(SALARY_24K, days, others), SETTINGS);
    const withLog = calculatePeriodPay(
      input(SALARY_24K, days, [...others, log(day, '09:30', '23:00')], [ot(day, '18:00', '23:00')]),
      SETTINGS,
    );
    expect(withoutLog.absentDays).toBe(1);
    expect(withoutLog.reviewDays).toBe(0);
    expect(withLog).toEqual({ ...withoutLog, reviewDays: 1 });
  });

  it('pays a logged holiday under unpaid leave like the same holiday without leave, plus a review flag', () => {
    const holiday = '2026-06-12';
    const withLeave = oneDay(holiday, { holiday: 'regular', leave: 'unpaid' });
    const noLeave = oneDay(holiday, { holiday: 'regular' });
    const logs = [log(holiday, '09:00', '18:00')];
    const pay = calculatePeriodPay(input(SALARY_24K, withLeave, logs), SETTINGS);
    expect(pay).toMatchObject({ absentDays: 0, holidayMinutes: 480, holidayPay: 110345n, reviewDays: 1 });
    expect(pay).toEqual({ ...calculatePeriodPay(input(SALARY_24K, noLeave, logs), SETTINGS), reviewDays: 1 });
    // No log: no absence and no flag, the same as without leave.
    expect(calculatePeriodPay(input(SALARY_24K, withLeave, []), SETTINGS)).toEqual(calculatePeriodPay(input(SALARY_24K, noLeave, []), SETTINGS));
  });

  it('pays rest-day overtime under unpaid leave like the same rest day without leave, plus a review flag', () => {
    const sat = '2026-06-06';
    const withLeave = oneDay(sat, { restDay: true, leave: 'unpaid' });
    const noLeave = oneDay(sat, { restDay: true });
    const logs = [log(sat, '09:00', '13:00')];
    const overtime = [ot(sat, '09:00', '13:00')];
    const pay = calculatePeriodPay(input(SALARY_24K, withLeave, logs, overtime), SETTINGS);
    expect(pay.overtimeMinutes).toBe(240);
    expect(pay.overtimePay).toBe(93241n); // 240 × 2.29885… × 169%
    expect(pay.reviewDays).toBe(1);
    expect(pay).toEqual({ ...calculatePeriodPay(input(SALARY_24K, noLeave, logs, overtime), SETTINGS), reviewDays: 1 });
    expect(calculatePeriodPay(input(SALARY_24K, withLeave, []), SETTINGS)).toEqual(calculatePeriodPay(input(SALARY_24K, noLeave, []), SETTINGS));
  });

  it('does not flag a complete log on a day without leave', () => {
    const pay = calculatePeriodPay(input(SALARY_24K, oneDay(day), [log(day, '09:00', '18:00')]), SETTINGS);
    expect(pay.reviewDays).toBe(0);
  });

  it('floors late and undertime durations, not timestamps, when logs carry seconds', () => {
    const pay = calculatePeriodPay(
      input(SALARY_24K, oneDay(day), [{ shiftDate: day, timeIn: atSeconds(day, '09:00:59'), timeOut: atSeconds(day, '17:59:30') }]),
      SETTINGS,
    );
    expect(pay.lateMinutes).toBe(0); // 59 s
    expect(pay.undertimeMinutes).toBe(0); // 30 s
    expect(pay.workedMinutes).toBe(478); // 8 h 58 min 31 s − 60 min break
  });

  it('counts whole late minutes and floors overtime overlap computed from exact times', () => {
    const pay = calculatePeriodPay(
      input(
        SALARY_24K,
        oneDay(day),
        [{ shiftDate: day, timeIn: atSeconds(day, '09:01:30'), timeOut: atSeconds(day, '18:30:45') }],
        [ot(day, '18:00', '19:00')],
      ),
      SETTINGS,
    );
    expect(pay.lateMinutes).toBe(1);
    expect(pay.undertimeMinutes).toBe(0);
    expect(pay.overtimeMinutes).toBe(30);
  });
});

describe('calculatePeriodPay: rules to tests', () => {
  it('counts holidays as scheduled workdays when prorating basic pay', () => {
    // 1–15 June 2026, Sat/Sun off: 11 scheduled workdays including the 12 June holiday.
    // Hired 8 June: 8, 9, 10, 11, 12 and 15 June are employed workdays.
    const days = period('2026-06-01', '2026-06-15', { hire: '2026-06-08', holidays: { '2026-06-12': 'regular' } });
    const pay = calculatePeriodPay(input(SALARY_24K, days, []), SETTINGS);
    expect(pay.basicPay).toBe(654545n); // 12,000 × 6 ÷ 11 = 6,545.4545… (not 6,000 = 12,000 × 5 ÷ 10)
  });

  it('decides a night shift holiday by its shift date, not the calendar day it ends on', () => {
    const days = period('2026-06-11', '2026-06-12', { shift: NIGHT_SHIFT, holidays: { '2026-06-12': 'regular' } });
    const logs = [log('2026-06-11', '22:00', '07:00', '2026-06-12'), log('2026-06-12', '22:00', '07:00', '2026-06-13')];
    const pay = calculatePeriodPay(input(SALARY_24K, days, logs), SETTINGS);
    expect(pay.workedMinutes).toBe(960);
    // Only the shift that starts on 12 June earns the premium: 480 × 2.29885… × 100%.
    expect(pay.holidayMinutes).toBe(480);
    expect(pay.holidayPay).toBe(110345n);
  });

  it('pays and deducts nothing when no day of the period is employed', () => {
    const days = period('2026-06-01', '2026-06-15').map((d) => ({ ...d, employed: false }));
    const pay = calculatePeriodPay(input(SALARY_24K, days, []), SETTINGS);
    expect(pay).toMatchObject({ basicPay: 0n, sss: 0n, philhealth: 0n, pagibig: 0n, grossPay: 0n, netPay: 0n });
  });
});

describe('calculatePeriodPay: split attendance logs', () => {
  it('pays only the punched intervals on a holiday, not the gap between them', () => {
    const holiday = '2026-06-12';
    const pay = calculatePeriodPay(
      input(
        SALARY_24K,
        oneDay(holiday, { holiday: 'regular' }),
        [log(holiday, '09:00', '10:00'), log(holiday, '19:00', '20:00')],
        [ot(holiday, '18:00', '20:00')],
      ),
      SETTINGS,
    );
    expect(pay.workedMinutes).toBe(60);
    expect(pay.holidayMinutes).toBe(60);
    expect(pay.holidayPay).toBe(13793n); // 60 × 2.29885… × 100%
    expect(pay.overtimeMinutes).toBe(60); // 19:00–20:00 only
    expect(pay.overtimePay).toBe(35862n); // 60 × 2.29885… × 260%
    expect(pay.reviewDays).toBe(1);
  });

  it('imputes a missing time out per log and keeps the later punch for overtime', () => {
    const day = '2026-06-03';
    const pay = calculatePeriodPay(
      input(SALARY_24K, oneDay(day), [log(day, '09:00', null), log(day, '18:00', '20:00')], [ot(day, '18:00', '20:00')]),
      SETTINGS,
    );
    expect(pay.overtimeMinutes).toBe(120);
    expect(pay.overtimePay).toBe(34483n); // 120 × 2.29885… × 125%
    expect(pay.undertimeMinutes).toBe(0);
    expect(pay.reviewDays).toBe(1);
  });
});

describe('calculatePeriodPay: deductible minutes are missed paid minutes', () => {
  const day = '2026-06-03';
  const next = '2026-06-04';
  const SHIFT_PAID_MINUTES = 480;
  const payFor = (logs: LogEntry[], overrides: Partial<DayInput> = {}, overtime: OvertimeEntry[] = []) =>
    calculatePeriodPay(input(SALARY_24K, oneDay(day, overrides), logs, overtime), SETTINGS);

  // Raw minutes keep the punch deviations. Amounts are minutes × 2,400,000 × 12 ÷ (261 × 480) centavos, worked by hand.
  it.each([
    // in, out, raw late, raw undertime, deductible, deduction
    ['full shift', '09:00', '18:00', 0, 0, 0, 0n],
    ['12:00 to 12:30', '12:00', '12:30', 180, 330, 450, 103448n],
    ['morning only', '09:00', '12:00', 0, 360, 300, 68966n],
    ['afternoon only', '14:00', '18:00', 300, 0, 240, 55172n],
    ['late by one minute', '09:01', '18:00', 1, 0, 1, 230n],
    ['out one minute early', '09:00', '17:59', 0, 1, 1, 230n],
    ['in at break start', '13:00', '18:00', 240, 0, 240, 55172n],
    ['in during the break', '13:30', '18:00', 270, 0, 240, 55172n],
    ['in one minute after the break', '14:01', '18:00', 301, 0, 241, 55402n],
    ['out one minute before the break', '09:00', '12:59', 0, 301, 241, 55402n],
    ['out at break start', '09:00', '13:00', 0, 300, 240, 55172n],
    ['out during the break', '09:00', '13:30', 0, 270, 240, 55172n],
    ['out at break end', '09:00', '14:00', 0, 240, 240, 55172n],
    ['only inside the break', '13:10', '13:50', 250, 250, 480, 110345n],
    ['early in and late out', '08:00', '19:00', 0, 0, 0, 0n],
    ['first punch at shift end', '18:00', '19:00', 540, 0, 480, 110345n],
    ['first punch after shift end', '19:00', '20:00', 600, 0, 480, 110345n],
    ['last punch before shift start', '06:00', '08:00', 0, 600, 480, 110345n],
    // Bad data: no time was worked, so the two missed windows must not overlap and charge minutes twice.
    ['time out before time in', '12:00', '10:00', 180, 480, 480, 110345n],
    ['time out equal to time in', '12:00', '12:00', 180, 360, 480, 110345n],
  ] as const)('day shift, %s', (_name, timeIn, timeOut, late, undertime, deductible, deduction) => {
    const pay = payFor([log(day, timeIn, timeOut)]);
    expect(pay.lateMinutes).toBe(late);
    expect(pay.undertimeMinutes).toBe(undertime);
    expect(pay.deductibleMinutes).toBe(deductible);
    expect(pay.lateUndertimeDeduction).toBe(deduction);
    expect(pay.workedMinutes).toBe(SHIFT_PAID_MINUTES - deductible);
    expect(pay.absentDays).toBe(0);
  });

  it('charges a full absence the same 480 minutes, through the absence line only', () => {
    const absent = payFor([]);
    expect(absent).toMatchObject({ absentDays: 1, absenceDeduction: 110345n, deductibleMinutes: 0, lateUndertimeDeduction: 0n });
    const mostlyMissed = payFor([log(day, '12:00', '12:30')]);
    expect(mostlyMissed.grossPay - absent.grossPay).toBe(6897n); // 30 worked minutes × 2.29885…
  });

  it('never deducts more than an absence, and pays every scheduled minute worked, for any punch pair', () => {
    const start = at(day, '06:00').getTime();
    for (let from = 0; from < 16 * 60; from += 7) {
      for (let to = from + 1; to <= 16 * 60; to += 11) {
        const entry = { shiftDate: day, timeIn: new Date(start + from * 60_000), timeOut: new Date(start + to * 60_000) };
        const pay = payFor([entry]);
        // Independent oracle: walk the shift minute by minute. Offsets are from 06:00, so the
        // shift is 180–720 and the break 420–480.
        let missed = 0;
        for (let minute = 180; minute < 720; minute++) {
          if (minute >= 420 && minute < 480) continue;
          if (minute < from || minute >= to) missed++;
        }
        if (pay.deductibleMinutes !== missed || pay.workedMinutes !== SHIFT_PAID_MINUTES - missed || pay.lateUndertimeDeduction > 110345n) {
          expect.fail(`in +${from}, out +${to}: deductible ${pay.deductibleMinutes}, worked ${pay.workedMinutes}, expected missed ${missed}`);
        }
      }
    }
  });

  it.each([
    ['late across the break', '03:30', '07:00', 330, 0, 270],
    ['in during the break', '02:30', '07:00', 270, 0, 240],
    ['out during the break', '22:00', '02:30', 0, 270, 240],
    ['out before midnight', '22:00', '23:30', 0, 450, 390],
    ['late and early out either side of the break', '01:00', '04:00', 180, 180, 360],
  ] as const)('night shift, %s', (_name, timeIn, timeOut, late, undertime, deductible) => {
    const date = (time: string) => (time >= '22:00' ? day : next);
    const entry = { shiftDate: day, timeIn: at(date(timeIn), timeIn), timeOut: at(date(timeOut), timeOut) };
    const pay = payFor([entry], { shift: NIGHT_SHIFT });
    expect(pay).toMatchObject({ lateMinutes: late, undertimeMinutes: undertime, deductibleMinutes: deductible });
    expect(pay.workedMinutes).toBe(SHIFT_PAID_MINUTES - deductible);
  });

  it('excludes the mid shift break too', () => {
    expect(payFor([log(day, '18:00', '22:00')], { shift: MID_SHIFT })).toMatchObject({ lateMinutes: 300, deductibleMinutes: 240 });
  });

  it('deducts only late time when the time out is missing', () => {
    expect(payFor([log(day, '14:00', null)])).toMatchObject({
      lateMinutes: 300, undertimeMinutes: 0, deductibleMinutes: 240, lateUndertimeDeduction: 55172n, reviewDays: 1,
    });
    // Nothing of the shift was worked, so it costs a full day and no more.
    expect(payFor([log(day, '19:00', null)])).toMatchObject({
      lateMinutes: 600, undertimeMinutes: 0, deductibleMinutes: 480, lateUndertimeDeduction: 110345n, reviewDays: 1,
    });
  });

  it('deducts nothing on a holiday, a rest day or an unpaid-leave absence', () => {
    const logs = [log(day, '12:00', '12:30')];
    const none = { lateMinutes: 0, undertimeMinutes: 0, deductibleMinutes: 0, lateUndertimeDeduction: 0n };
    for (const holiday of ['regular', 'special'] as const) expect(payFor(logs, { holiday })).toMatchObject({ ...none, absentDays: 0 });
    expect(payFor(logs, { restDay: true })).toMatchObject({ ...none, absentDays: 0 });
    expect(payFor(logs, { leave: 'unpaid' })).toMatchObject({ ...none, absentDays: 1, absenceDeduction: 110345n });
  });

  it('floors late and undertime seconds separately, in the employee\'s favour', () => {
    const entry = { shiftDate: day, timeIn: new Date(`${day}T09:01:40+08:00`), timeOut: new Date(`${day}T17:58:20+08:00`) };
    expect(payFor([entry])).toMatchObject({ lateMinutes: 1, undertimeMinutes: 1, deductibleMinutes: 2, lateUndertimeDeduction: 460n });
  });

  it.each([
    // in, out, raw late, raw undertime, deductible, worked (each window floored separately)
    ['in 40 s into the break', '13:00:40', '18:00:00', 240, 0, 240, 240],
    ['in 40 s after the break', '14:00:40', '18:00:00', 300, 0, 240, 239],
    ['out 40 s before the break', '09:00:00', '12:59:20', 0, 300, 240, 239],
  ] as const)('floors seconds at the edges of the break, %s', (_name, timeIn, timeOut, late, undertime, deductible, worked) => {
    const entry = { shiftDate: day, timeIn: new Date(`${day}T${timeIn}+08:00`), timeOut: new Date(`${day}T${timeOut}+08:00`) };
    expect(payFor([entry])).toMatchObject({
      lateMinutes: late, undertimeMinutes: undertime, deductibleMinutes: deductible, workedMinutes: worked,
    });
  });

  it('adds the days up before rounding the deduction once', () => {
    const days = period('2026-06-01', '2026-06-03');
    const logs = [log('2026-06-01', '09:01', '18:00'), log('2026-06-02', '14:00', '18:00'), log('2026-06-03', '09:00', '13:30')];
    const pay = calculatePeriodPay(input(SALARY_24K, days, logs), SETTINGS);
    expect(pay).toMatchObject({ lateMinutes: 301, undertimeMinutes: 270, deductibleMinutes: 481 });
    expect(pay.lateUndertimeDeduction).toBe(110575n); // 481 × 229.885…; rounding each day first gives 110574
  });

  it('keeps approved overtime pay separate from the deduction', () => {
    const pay = payFor([log(day, '14:00', '20:00')], {}, [ot(day, '18:00', '20:00')]);
    expect(pay).toMatchObject({ deductibleMinutes: 240, overtimeMinutes: 120, overtimePay: 34483n, lateUndertimeDeduction: 55172n });
  });
});

describe('calculatePeriodPay: split days deduct uncovered paid minutes', () => {
  const day = '2026-06-03';
  const next = '2026-06-04';
  const payFor = (logs: LogEntry[], overrides: Partial<DayInput> = {}) =>
    calculatePeriodPay(input(SALARY_24K, oneDay(day, overrides), logs), SETTINGS);

  it.each([
    // logs, raw late, raw undertime, deductible, deduction
    ['overlapping logs', [['09:00', '14:30'], ['12:00', '18:00']], 0, 0, 0, 0n],
    ['touching logs', [['09:00', '12:00'], ['12:00', '18:00']], 0, 0, 0, 0n],
    ['a gap spanning the break', [['09:00', '12:00'], ['15:00', '18:00']], 0, 0, 120, 27586n],
    ['a gap wholly inside the break', [['09:00', '13:10'], ['13:50', '18:00']], 0, 0, 0, 0n],
    ['late, a gap and undertime', [['09:30', '11:00'], ['15:00', '17:00']], 30, 60, 270, 62069n],
    ['a log before the shift', [['06:00', '08:00'], ['14:00', '18:00']], 0, 0, 240, 55172n],
    ['a log after the shift', [['09:00', '12:00'], ['19:00', '21:00']], 0, 0, 300, 68966n],
    ['only logs outside the shift', [['06:00', '08:00'], ['19:00', '21:00']], 0, 0, 480, 110345n],
    ['a missing time out on the last log', [['10:00', '12:00'], ['15:00', null]], 60, 0, 180, 41379n],
    ['a missing time out on the first log', [['10:00', null], ['15:00', '16:00']], 60, 0, 60, 13793n],
  ] as const)('%s', (_name, punches, late, undertime, deductible, deduction) => {
    const logs = punches.map(([timeIn, timeOut]) => log(day, timeIn, timeOut));
    const expected = {
      lateMinutes: late,
      undertimeMinutes: undertime,
      deductibleMinutes: deductible,
      lateUndertimeDeduction: deduction,
      workedMinutes: 480 - deductible,
      absentDays: 0,
      reviewDays: 1,
    };
    expect(payFor(logs)).toMatchObject(expected);
    expect(payFor([...logs].reverse())).toMatchObject(expected);
  });

  it('a night shift split across midnight and the break', () => {
    const logs = [
      { shiftDate: day, timeIn: at(day, '22:30'), timeOut: at(next, '01:00') },
      { shiftDate: day, timeIn: at(next, '03:30'), timeOut: at(next, '06:00') },
    ];
    // 22:00–22:30 (30) + 01:00–03:30 minus the 02:00–03:00 break (90) + 06:00–07:00 (60)
    expect(payFor(logs, { shift: NIGHT_SHIFT })).toMatchObject({
      lateMinutes: 30, undertimeMinutes: 60, deductibleMinutes: 180, lateUndertimeDeduction: 41379n, workedMinutes: 300, reviewDays: 1,
    });
  });

  it('floors each uncovered window on its own', () => {
    const entry = (timeIn: string, timeOut: string) => ({
      shiftDate: day, timeIn: new Date(`${day}T${timeIn}+08:00`), timeOut: new Date(`${day}T${timeOut}+08:00`),
    });
    // Gaps of 40 s and 50 s: 90 s together, but under a minute each.
    const logs = [entry('09:00:00', '10:00:00'), entry('10:00:40', '11:00:00'), entry('11:00:50', '18:00:00')];
    expect(payFor(logs)).toMatchObject({ deductibleMinutes: 0, lateUndertimeDeduction: 0n });
  });
});

describe('calculatePeriodPay: attendance on approved paid leave', () => {
  const day = '2026-06-03';
  const payFor = (logs: LogEntry[], overrides: Partial<DayInput> = {}, overtime: OvertimeEntry[] = []) =>
    calculatePeriodPay(input(SALARY_24K, oneDay(day, { leave: 'paid', ...overrides }), logs, overtime), SETTINGS);

  it('costs the same as staying on leave, keeps the recorded minutes and flags the day', () => {
    const stayed = payFor([]);
    const cameIn = payFor([log(day, '12:00', '12:30')]);
    expect(stayed).toMatchObject({ absentDays: 0, deductibleMinutes: 0, reviewDays: 0, grossPay: 1200000n });
    expect(cameIn).toEqual({ ...stayed, lateMinutes: 180, undertimeMinutes: 330, workedMinutes: 30, reviewDays: 1 });
  });

  it('flags a full day worked on paid leave and adds no extra pay', () => {
    expect(payFor([log(day, '09:00', '18:00')])).toMatchObject({ workedMinutes: 480, grossPay: 1200000n, reviewDays: 1 });
  });

  it('pays approved overtime as usual', () => {
    expect(payFor([log(day, '14:00', '20:00')], {}, [ot(day, '18:00', '20:00')])).toMatchObject({
      lateMinutes: 300, deductibleMinutes: 0, lateUndertimeDeduction: 0n, overtimeMinutes: 120, overtimePay: 34483n, reviewDays: 1,
    });
  });

  it('pays the night premium as usual', () => {
    const logs = [log(day, '22:00', '00:00', '2026-06-04')];
    expect(payFor(logs, { shift: NIGHT_SHIFT })).toMatchObject({
      nightMinutes: 120, nightPremium: 2759n, deductibleMinutes: 0, reviewDays: 1,
    });
  });

  it('flags a split day with a missing time out once and deducts nothing', () => {
    expect(payFor([log(day, '10:00', '11:00'), log(day, '15:00', null)])).toMatchObject({
      workedMinutes: 240, deductibleMinutes: 0, lateUndertimeDeduction: 0n, absentDays: 0, reviewDays: 1,
    });
  });

  it.each([
    ['holiday', { holiday: 'regular' }, { holidayMinutes: 180, holidayPay: 41379n, overtimeMinutes: 0 }],
    ['rest day', { restDay: true }, { holidayMinutes: 0, holidayPay: 0n, overtimeMinutes: 180, overtimePay: 69931n }],
  ] as const)('pays a %s like the same day without leave, plus a review flag', (_name, overrides, expected) => {
    const logs = [log(day, '09:00', '12:00')];
    const overtime = [ot(day, '09:00', '12:00')];
    const pay = payFor(logs, overrides, overtime);
    expect(pay).toMatchObject({ ...expected, deductibleMinutes: 0 });
    expect(pay).toEqual({ ...payFor(logs, { ...overrides, leave: null }, overtime), reviewDays: 1 });
  });
});
