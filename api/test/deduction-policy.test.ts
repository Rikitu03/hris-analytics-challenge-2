import { describe, expect, it } from 'vitest';
import { calculatePeriodPay } from '../src/payroll/calculator.js';
import type {
  DayInput,
  EmployeePeriodInput,
  HolidayType,
  LeaveKind,
  LogEntry,
  PayLines,
  PayrollSettings,
  ShiftTimes,
} from '../src/payroll/types.js';

/**
 * Acceptance tests for the deduction rules in docs/payroll-rules.md: missed paid minutes, approved paid leave precedence and merged split logs.
 *
 * Every expected value below comes from the rule, not from the calculator:
 * - deductible minutes = scheduled PAID minutes (break excluded) not covered by the punches;
 * - a day can never lose more than its 480 paid minutes;
 * - the money line is deductible minutes x salary x 12 / 261 / 480, rounded once half-up.
 * The oracle walks the shift minute by minute so it shares no logic with the calculator.
 */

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

const SALARY_24K = 2_400_000n;
const SALARY_38K = 3_800_000n;
const SALARY_60K = 6_000_000n;

/** Wednesday. Every single-day check uses this shift date. */
const WED = '2026-06-03';

// ---------------------------------------------------------------- fixtures

/** Minutes since 00:00 of the shift date, Manila. `nextDay` is for punches after midnight. */
const T = (hhmm: string, nextDay = false): number => {
  const [h, m] = hhmm.split(':').map(Number) as [number, number];
  return h * 60 + m + (nextDay ? 1440 : 0);
};

/** A Manila instant, given as minutes after 00:00 of `date`. */
const abs = (date: string, minutes: number): Date => new Date(Date.parse(`${date}T00:00:00+08:00`) + minutes * 60_000);

/** A punch pair in minutes after 00:00 of the shift date. `out` null means no clock-out. */
type Punch = [inMinutes: number, outMinutes: number | null];

const logOf = (date: string, [i, o]: Punch): LogEntry => ({ shiftDate: date, timeIn: abs(date, i), timeOut: o === null ? null : abs(date, o) });

function day(date: string, overrides: Partial<DayInput> = {}): DayInput {
  return { date, employed: true, restDay: false, shift: DAY_SHIFT, holiday: null, leave: null, ...overrides };
}

/** Calendar days from `from` to `to`, Saturday and Sunday off, unless overridden. */
function period(
  from: string,
  to: string,
  options: { holidays?: Record<string, HolidayType>; leave?: Record<string, LeaveKind>; shift?: ShiftTimes } = {},
): DayInput[] {
  const days: DayInput[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    const date = new Date(t).toISOString().slice(0, 10);
    const weekday = new Date(t).getUTCDay();
    days.push(
      day(date, {
        restDay: weekday === 0 || weekday === 6,
        shift: options.shift ?? DAY_SHIFT,
        holiday: options.holidays?.[date] ?? null,
        leave: options.leave?.[date] ?? null,
      }),
    );
  }
  return days;
}

function pay(salary: bigint, days: DayInput[], logs: LogEntry[]): PayLines {
  const input: EmployeePeriodInput = { monthlySalaryCentavos: salary, days, logs, overtime: [] };
  return calculatePeriodPay(input, SETTINGS);
}

/** One employed workday on Wednesday 3 June with the given punches. */
function oneDay(shift: ShiftTimes, punches: Punch[], salary = SALARY_24K, overrides: Partial<DayInput> = {}): PayLines {
  return pay(
    salary,
    [day(WED, { shift, ...overrides })],
    punches.map((p) => logOf(WED, p)),
  );
}

/** One workday on Wednesday 3 June with punches, optional overrides and approved overtime (minutes after 00:00 of the shift date). */
function dayWith(
  shift: ShiftTimes,
  punches: Punch[],
  options: { salary?: bigint; overrides?: Partial<DayInput>; overtime?: [number, number][] } = {},
): PayLines {
  const input: EmployeePeriodInput = {
    monthlySalaryCentavos: options.salary ?? SALARY_24K,
    days: [day(WED, { shift, ...options.overrides })],
    logs: punches.map((p) => logOf(WED, p)),
    overtime: (options.overtime ?? []).map(([a, b]) => ({ shiftDate: WED, startAt: abs(WED, a), endAt: abs(WED, b), status: 'approved' })),
  };
  return calculatePeriodPay(input, SETTINGS);
}

// ------------------------------------------------------------------ oracle

const toMinutes = (hhmmss: string): number => {
  const [h, m] = hhmmss.split(':').map(Number) as [number, number];
  return h * 60 + m;
};

/**
 * Minute-by-minute count of paid shift minutes covered and missed by a set of attendance
 * intervals [in, out) (absolute minutes after 00:00 of the shift date). A paid minute is
 * missed when no interval covers it. `nightWorked` counts covered paid minutes in 22:00-06:00.
 */
function oracleLogs(shift: ShiftTimes, logs: [number, number][]) {
  const start = toMinutes(shift.start);
  let end = toMinutes(shift.end);
  if (end <= start) end += 1440;
  let breakFrom = toMinutes(shift.breakStart);
  if (breakFrom < start) breakFrom += 1440;
  const breakTo = breakFrom + shift.breakMinutes;
  let worked = 0;
  let missed = 0;
  let nightWorked = 0;
  for (let m = start; m < end; m += 1) {
    if (m >= breakFrom && m < breakTo) continue;
    if (logs.some(([i, o]) => m >= i && m < o)) {
      worked += 1;
      const clock = m % 1440;
      if (clock >= 1320 || clock < 360) nightWorked += 1;
    } else missed += 1;
  }
  return { start, span: end - start, worked, missed, nightWorked };
}

/** The single-log case of the oracle. */
const oracle = (shift: ShiftTimes, inMinutes: number, outMinutes: number) => oracleLogs(shift, [[inMinutes, outMinutes]]);

/** floor(x + 1/2) for a non-negative fraction: one half-up rounding. */
const roundDiv = (num: bigint, den: bigint): bigint => (2n * num + den) / (2n * den);
/** The money for `minutes` of paid time: salary x 12 / 261 / 480 per minute, rounded once. */
const minutePay = (salary: bigint, minutes: number): bigint => roundDiv(salary * 12n * BigInt(minutes), 261n * 480n);
/** The money for `days` whole days. */
const dayPay = (salary: bigint, days: number): bigint => roundDiv(salary * 12n * BigInt(days), 261n);

/** Deterministic pseudo-random numbers, so a failure reproduces. */
function lcg(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 0x1_0000_0000;
  };
}

const SHIFTS: [string, ShiftTimes][] = [
  ['day', DAY_SHIFT],
  ['mid', MID_SHIFT],
  ['night', NIGHT_SHIFT],
];

/** Every shift is 9 hours long. */
const SPAN = 540;

interface LogSet {
  punches: Punch[];
  /** The intervals the rule counts: a missing time out ends at the shift end. */
  effective: [number, number][];
  /** True when every interval overlaps the shift, so first in and last out are well defined. */
  touchesShift: boolean;
  /** Offsets from the shift start. */
  firstIn: number;
  lastOut: number;
}

/** Seeded sets of `count` logs: random, touching, nested, overlapping and outside the shift. */
function randomLogSet(next: () => number, shift: ShiftTimes, count: number): LogSet {
  const start = toMinutes(shift.start);
  const int = (lo: number, hi: number) => lo + Math.floor(next() * (hi - lo + 1));
  const rel: [number, number | null][] = [];
  const eff: [number, number][] = [];
  for (let k = 0; k < count; k += 1) {
    const prev = eff[k - 1];
    let mode = k === 0 || !prev ? 0 : int(0, 4);
    if (mode === 2 && prev && prev[1] - prev[0] < 3) mode = 0;
    let a: number;
    let b: number;
    if (mode === 1 && prev) {
      a = prev[1]; // touching
      b = a + int(1, 300);
    } else if (mode === 2 && prev) {
      a = int(prev[0] + 1, prev[1] - 2); // nested
      b = int(a + 1, prev[1] - 1);
    } else if (mode === 3 && prev) {
      a = int(prev[0], prev[1] - 1); // overlapping, running past the previous log
      b = prev[1] + int(1, 150);
    } else if (mode === 4) {
      if (next() < 0.5) {
        a = int(-300, -120); // wholly before the shift
        b = a + int(1, 100);
      } else {
        a = SPAN + int(5, 100); // wholly after the shift
        b = a + int(1, 150);
      }
    } else {
      a = int(-100, 560);
      b = a + int(1, 400);
    }
    const missingOut = mode !== 4 && a >= 0 && a < SPAN && next() < 0.15;
    rel.push([a, missingOut ? null : b]);
    eff.push([a, missingOut ? SPAN : b]);
  }
  return {
    punches: rel.map(([a, b]): Punch => [start + a, b === null ? null : start + b]),
    effective: eff.map(([a, b]): [number, number] => [start + a, start + b]),
    touchesShift: eff.every(([a, b]) => a < SPAN && b > 0),
    firstIn: Math.min(...eff.map(([a]) => a)),
    lastOut: Math.max(...eff.map(([, b]) => b)),
  };
}

/** Several seeded log sets for one shift. */
function logSets(shift: ShiftTimes, how: number, seed: number): LogSet[] {
  const next = lcg(seed);
  const sets: LogSet[] = [];
  for (let k = 0; k < how; k += 1) sets.push(randomLogSet(next, shift, next() < 0.6 ? 2 : 3));
  return sets;
}

// ------------------------------------------------------------------- tests

describe('deduction policy: the stated cases, day shift, salary 24,000', () => {
  // 24,000 x 12 / 261 / 480 = 229.885... centavos a minute. Expected pesos are worked by hand:
  //   480 min = 110,344.83 -> 110,345   450 min = 103,448.28 -> 103,448
  //   300 min =  68,965.52 ->  68,966   240 min =  55,172.41 ->  55,172
  const cases: { name: string; punch: Punch; deductible: number; worked: number; centavos: bigint }[] = [
    { name: 'a log wholly after the shift (19:00-19:30) is worth a full absence', punch: [T('19:00'), T('19:30')], deductible: 480, worked: 0, centavos: 110_345n },
    { name: '12:00-12:30 misses 450 paid minutes', punch: [T('12:00'), T('12:30')], deductible: 450, worked: 30, centavos: 103_448n },
    { name: '09:00-12:00 misses 300 paid minutes', punch: [T('09:00'), T('12:00')], deductible: 300, worked: 180, centavos: 68_966n },
    { name: '14:00-18:00 misses 240 paid minutes', punch: [T('14:00'), T('18:00')], deductible: 240, worked: 240, centavos: 55_172n },
    { name: 'the full shift misses nothing', punch: [T('09:00'), T('18:00')], deductible: 0, worked: 480, centavos: 0n },
  ];

  it.each(cases)('$name', ({ punch, deductible, worked, centavos }) => {
    const pay = oneDay(DAY_SHIFT, [punch]);
    expect(pay.deductibleMinutes).toBe(deductible);
    expect(pay.workedMinutes).toBe(worked);
    expect(pay.lateUndertimeDeduction).toBe(centavos);
    expect(pay.absentDays).toBe(0);
    expect(pay.absenceDeduction).toBe(0n);
  });

  it('a day with no log is one absence, worth exactly the 480-minute deduction', () => {
    const absent = pay(SALARY_24K, [day(WED)], []);
    expect(absent.absentDays).toBe(1);
    expect(absent.absenceDeduction).toBe(110_345n);
    expect(absent.lateUndertimeDeduction).toBe(0n);
    expect(absent.deductibleMinutes).toBe(0);
    const offShift = oneDay(DAY_SHIFT, [[T('19:00'), T('19:30')]]);
    expect(offShift.lateUndertimeDeduction).toBe(absent.absenceDeduction);
  });

  it('keeps lateMinutes and undertimeMinutes as raw punch deviations, breaks included', () => {
    // 12:00-12:30: 180 late + 330 undertime = 510 raw, more than a day's 480. Raw is never capped.
    const noon = oneDay(DAY_SHIFT, [[T('12:00'), T('12:30')]]);
    expect([noon.lateMinutes, noon.undertimeMinutes, noon.deductibleMinutes]).toEqual([180, 330, 450]);
    // 09:00-12:00: 360 undertime counts the hour of lunch; only 300 are deductible.
    const morning = oneDay(DAY_SHIFT, [[T('09:00'), T('12:00')]]);
    expect([morning.lateMinutes, morning.undertimeMinutes, morning.deductibleMinutes]).toEqual([0, 360, 300]);
    const afternoon = oneDay(DAY_SHIFT, [[T('14:00'), T('18:00')]]);
    expect([afternoon.lateMinutes, afternoon.undertimeMinutes, afternoon.deductibleMinutes]).toEqual([300, 0, 240]);
    // In at 15:00: 360 raw late, 300 missed paid minutes (09-13 and 14-15).
    const late = oneDay(DAY_SHIFT, [[T('15:00'), T('18:00')]]);
    expect([late.lateMinutes, late.undertimeMinutes, late.deductibleMinutes, late.workedMinutes]).toEqual([360, 0, 300, 180]);
  });

  it('does not deduct the unpaid break, including partial overlaps', () => {
    // [in, out, missed paid minutes, worked paid minutes], all on the 09:00-18:00 shift.
    const table: [string, string, number, number][] = [
      ['13:30', '18:00', 240, 240], // arrives mid-break: only the 09-13 block is missed
      ['09:00', '13:30', 240, 240], // leaves mid-break: only the 14-18 block is missed
      ['09:00', '13:00', 240, 240], // leaves as the break starts
      ['14:00', '18:00', 240, 240], // arrives as the break ends
      ['12:30', '13:30', 450, 30], // 30 paid minutes before the break only
      ['13:15', '13:45', 480, 0], // entirely inside the break: nothing was worked
      ['13:45', '14:15', 465, 15], // 15 minutes of the break (unpaid), then 15 paid minutes
      ['09:00', '17:30', 30, 450],
      ['09:30', '18:00', 30, 450],
    ];
    for (const [i, o, missed, worked] of table) {
      const p = oneDay(DAY_SHIFT, [[T(i), T(o)]]);
      expect([i, o, p.deductibleMinutes, p.workedMinutes]).toEqual([i, o, missed, worked]);
      expect(p.lateUndertimeDeduction).toBe(minutePay(SALARY_24K, missed));
    }
  });

  it('pays early arrival and late departure nothing extra and deducts nothing without approved OT', () => {
    const p = oneDay(DAY_SHIFT, [[T('08:00'), T('19:00')]]);
    expect([p.deductibleMinutes, p.workedMinutes, p.lateMinutes, p.undertimeMinutes]).toEqual([0, 480, 0, 0]);
    expect(p.lateUndertimeDeduction).toBe(0n);
    expect(p.overtimePay).toBe(0n);
  });
});

describe('deduction policy: mid and night shifts, hand-derived', () => {
  it('mid shift: arriving inside the 17:00-18:00 break misses only the first four paid hours', () => {
    const p = oneDay(MID_SHIFT, [[T('17:30'), T('22:00')]]);
    expect([p.deductibleMinutes, p.workedMinutes]).toEqual([240, 240]);
    expect(p.lateUndertimeDeduction).toBe(55_172n);
  });

  it('mid shift: 13:00-17:00 only misses the second paid block', () => {
    const p = oneDay(MID_SHIFT, [[T('13:00'), T('17:00')]]);
    expect([p.deductibleMinutes, p.workedMinutes, p.undertimeMinutes]).toEqual([240, 240, 300]);
  });

  it('night shift: 23:00 to 06:00 misses the first and last paid hour', () => {
    const p = oneDay(NIGHT_SHIFT, [[T('23:00'), T('06:00', true)]]);
    expect([p.deductibleMinutes, p.workedMinutes, p.lateMinutes, p.undertimeMinutes]).toEqual([120, 360, 60, 60]);
    // 120 x 229.885 = 27,586.21
    expect(p.lateUndertimeDeduction).toBe(27_586n);
  });

  it('night shift: a punch after midnight but before the 02:00 break misses only pre-arrival paid time', () => {
    const p = oneDay(NIGHT_SHIFT, [[T('01:30', true), T('07:00', true)]]);
    // missed 22:00-01:30 = 210; worked 01:30-02:00 (30) + 03:00-07:00 (240)
    expect([p.deductibleMinutes, p.workedMinutes, p.lateMinutes]).toEqual([210, 270, 210]);
    expect(p.lateUndertimeDeduction).toBe(minutePay(SALARY_24K, 210));
  });

  it('night shift: leaving inside the 02:00-03:00 break does not charge the break', () => {
    const p = oneDay(NIGHT_SHIFT, [[T('22:00'), T('02:30', true)]]);
    // worked 22:00-02:00 = 240; missed 03:00-07:00 = 240. Raw undertime is 270 (it includes the break).
    expect([p.deductibleMinutes, p.workedMinutes, p.undertimeMinutes]).toEqual([240, 240, 270]);
  });
});

describe('deduction policy: independent minute-by-minute oracle', () => {
  /** Offsets from the shift start, dense around the break edges and the shift edges. */
  function offsets(): number[] {
    const set = new Set<number>();
    for (let v = -120; v <= 600; v += 15) set.add(v);
    for (const edge of [0, 240, 300, 540]) for (const d of [-2, -1, 0, 1, 2]) set.add(edge + d);
    for (const v of [-61, -59, 7, 33, 121, 271, 389, 503]) set.add(v);
    return [...set].sort((a, b) => a - b);
  }

  function pairs(): [number, number][] {
    const o = offsets();
    const out: [number, number][] = [];
    for (let i = 0; i < o.length; i += 1) for (let j = i + 1; j < o.length; j += 1) out.push([o[i] as number, o[j] as number]);
    const next = lcg(20261220);
    for (let k = 0; k < 800; k += 1) {
      const a = Math.floor(next() * 800) - 150;
      const b = a + 1 + Math.floor(next() * (700 - a < 1 ? 1 : 700 - a));
      out.push([a, b]);
    }
    return out;
  }

  it.each(SHIFTS)('%s shift: deductible, worked and money match the oracle for every punch pair', (_name, shift) => {
    const failures: unknown[] = [];
    let checked = 0;
    for (const salary of [SALARY_24K, SALARY_60K]) {
      for (const [a, b] of pairs()) {
        const start = toMinutes(shift.start);
        const o = oracle(shift, start + a, start + b);
        const p = oneDay(shift, [[start + a, start + b]], salary);
        checked += 1;
        const bad: Record<string, unknown> = {};
        if (p.deductibleMinutes !== o.missed) bad.deductibleMinutes = [p.deductibleMinutes, o.missed];
        if (p.workedMinutes !== o.worked) bad.workedMinutes = [p.workedMinutes, o.worked];
        if (p.lateUndertimeDeduction !== minutePay(salary, o.missed)) bad.lateUndertimeDeduction = [String(p.lateUndertimeDeduction), String(minutePay(salary, o.missed))];
        if (p.absentDays !== 0 || p.absenceDeduction !== 0n) bad.absence = [p.absentDays, String(p.absenceDeduction)];
        if (p.reviewDays !== 0) bad.reviewDays = p.reviewDays;
        // Raw deviations are only well defined when the punches touch the shift.
        if (a < o.span && b > 0) {
          if (p.lateMinutes !== Math.max(0, a)) bad.lateMinutes = [p.lateMinutes, Math.max(0, a)];
          if (p.undertimeMinutes !== Math.max(0, o.span - b)) bad.undertimeMinutes = [p.undertimeMinutes, Math.max(0, o.span - b)];
        }
        if (Object.keys(bad).length > 0) failures.push({ salary: String(salary), in: a, out: b, bad });
      }
    }
    expect(checked).toBeGreaterThan(3000);
    expect(failures.slice(0, 5)).toEqual([]);
    expect(failures).toHaveLength(0);
  });

  it.each(SHIFTS)('%s shift: worked + deductible is 480 and the deduction never passes one absence', (_name, shift) => {
    const absentDay = pay(SALARY_38K, [day(WED, { shift })], []);
    const failures: unknown[] = [];
    for (const [a, b] of pairs()) {
      const start = toMinutes(shift.start);
      const p = oneDay(shift, [[start + a, start + b]], SALARY_38K);
      if (p.workedMinutes + p.deductibleMinutes !== 480) failures.push({ in: a, out: b, sum: p.workedMinutes + p.deductibleMinutes });
      if (p.deductibleMinutes < 0 || p.deductibleMinutes > 480) failures.push({ in: a, out: b, deductible: p.deductibleMinutes });
      if (p.lateUndertimeDeduction > absentDay.absenceDeduction) failures.push({ in: a, out: b, deduction: String(p.lateUndertimeDeduction), cap: String(absentDay.absenceDeduction) });
    }
    expect(failures.slice(0, 5)).toEqual([]);
  });

  it.each(SHIFTS)('%s shift: working more scheduled minutes never lowers net pay', (_name, shift) => {
    const start = toMinutes(shift.start);
    const failures: unknown[] = [];
    for (const salary of [SALARY_24K, SALARY_38K]) {
      const net = (a: number, b: number) => oneDay(shift, [[start + a, start + b]], salary).netPay;
      for (let a = -10; a <= 540; a += 10) {
        for (let b = a + 10; b <= 550; b += 10) {
          const base = net(a, b);
          const earlier = net(a - 1, b);
          const later = net(a, b + 1);
          if (earlier < base) failures.push({ salary: String(salary), in: a, out: b, change: 'in 1 minute earlier', base: String(base), now: String(earlier) });
          if (later < base) failures.push({ salary: String(salary), in: a, out: b, change: 'out 1 minute later', base: String(base), now: String(later) });
        }
      }
      // Any punch pair that contains another earns at least as much, not just one-minute steps.
      const next = lcg(77);
      for (let k = 0; k < 600; k += 1) {
        const a = Math.floor(next() * 700) - 100;
        const b = a + 1 + Math.floor(next() * 400);
        const outerA = a - Math.floor(next() * 120);
        const outerB = b + Math.floor(next() * 120);
        if (net(outerA, outerB) < net(a, b)) failures.push({ salary: String(salary), inner: [a, b], outer: [outerA, outerB] });
      }
    }
    expect(failures.slice(0, 5)).toEqual([]);
  });

  it('crosses a tax bracket in the monotonic sweep (salary 38,000 puts taxable pay across 16,667)', () => {
    // basic 19,000 - SSS 875 - PhilHealth 475 - Pag-IBIG 100 = 17,550 taxable with no deduction,
    // a full absence (1,747.13) takes it to 15,802.87, below the 16,667 bracket edge.
    const full = oneDay(DAY_SHIFT, [[T('09:00'), T('18:00')]], SALARY_38K);
    const none = pay(SALARY_38K, [day(WED)], []);
    expect(full.taxablePay).toBe(1_755_000n);
    expect(full.taxablePay).toBeGreaterThan(1_666_700n);
    expect(none.taxablePay).toBeLessThan(1_666_700n);
  });
});

describe('deduction policy: missing time out and split logs', () => {
  it('a missing time out is counted to the shift end, so only the late part is deducted', () => {
    const noOut = oneDay(DAY_SHIFT, [[T('10:00'), null]]);
    expect([noOut.deductibleMinutes, noOut.workedMinutes, noOut.undertimeMinutes, noOut.lateMinutes, noOut.reviewDays]).toEqual([60, 420, 0, 60, 1]);
    expect(noOut.lateUndertimeDeduction).toBe(minutePay(SALARY_24K, 60));
    // Arriving 14:30, the first 240 paid minutes and 30 more after the break are missed.
    const afternoon = oneDay(DAY_SHIFT, [[T('14:30'), null]]);
    expect([afternoon.deductibleMinutes, afternoon.workedMinutes, afternoon.reviewDays]).toEqual([270, 210, 1]);
    // On time, no time out: nothing is deducted but HR is asked to review.
    const onTime = oneDay(DAY_SHIFT, [[T('09:00'), null]]);
    expect([onTime.deductibleMinutes, onTime.workedMinutes, onTime.undertimeMinutes, onTime.reviewDays]).toEqual([0, 480, 0, 1]);
    expect(onTime.lateUndertimeDeduction).toBe(0n);
  });

  it('a missing time out on a night shift is imputed to 07:00 the next day', () => {
    const p = oneDay(NIGHT_SHIFT, [[T('22:30'), null]]);
    expect([p.deductibleMinutes, p.workedMinutes, p.undertimeMinutes, p.reviewDays]).toEqual([30, 450, 0, 1]);
  });

  // Day shift, salary 24,000. Expected minutes are counted by hand from the rule:
  // a scheduled paid minute (09-13 and 14-18) is missed when no log covers it.
  const splitCases: { name: string; punches: Punch[]; deductible: number; worked: number; late?: number; under?: number }[] = [
    { name: 'a confirmed gap between logs is deducted (09-11 and 15-18 miss 11-13 and 14-15)', punches: [[T('09:00'), T('11:00')], [T('15:00'), T('18:00')]], deductible: 180, worked: 300, late: 0, under: 0 },
    { name: 'missed time before, between and after the logs adds up (10-12 and 15-17)', punches: [[T('10:00'), T('12:00')], [T('15:00'), T('17:00')]], deductible: 240, worked: 240, late: 60, under: 60 },
    { name: 'overlapping logs count once (09-12 and 11-18)', punches: [[T('09:00'), T('12:00')], [T('11:00'), T('18:00')]], deductible: 0, worked: 480, late: 0, under: 0 },
    { name: 'touching logs leave no gap (09-12 and 12-18)', punches: [[T('09:00'), T('12:00')], [T('12:00'), T('18:00')]], deductible: 0, worked: 480 },
    { name: 'a log nested inside another adds nothing (09-18 and 10-11)', punches: [[T('09:00'), T('18:00')], [T('10:00'), T('11:00')]], deductible: 0, worked: 480 },
    { name: 'a gap that is only the unpaid break is not deducted (09-13 and 14-18)', punches: [[T('09:00'), T('13:00')], [T('14:00'), T('18:00')]], deductible: 0, worked: 480 },
    { name: 'a gap that starts before the break deducts only its paid part (09-12:30 and 13:30-18)', punches: [[T('09:00'), T('12:30')], [T('13:30'), T('18:00')]], deductible: 30, worked: 450 },
    { name: 'a log before the shift never offsets missed shift time (06-09 and 15-18)', punches: [[T('06:00'), T('09:00')], [T('15:00'), T('18:00')]], deductible: 300, worked: 180, late: 0, under: 0 },
    { name: 'a log after the shift never offsets missed shift time (12-18 and 19-20)', punches: [[T('12:00'), T('18:00')], [T('19:00'), T('20:00')]], deductible: 180, worked: 300, late: 180, under: 0 },
    { name: 'a missing time out on the last log is imputed to the shift end (09-11 and 15-)', punches: [[T('09:00'), T('11:00')], [T('15:00'), null]], deductible: 180, worked: 300, under: 0 },
    { name: 'the same logs in the other order give the same answer (15- and 09-11)', punches: [[T('15:00'), null], [T('09:00'), T('11:00')]], deductible: 180, worked: 300, under: 0 },
    { name: 'a missing time out first in the list still ends at the shift end (14- and 09-10)', punches: [[T('14:00'), null], [T('09:00'), T('10:00')]], deductible: 180, worked: 300 },
    { name: 'a missing time out covers to the shift end, so a later log adds nothing (09- and 12-13)', punches: [[T('09:00'), null], [T('12:00'), T('13:00')]], deductible: 0, worked: 480 },
  ];

  it.each(splitCases)('$name', ({ punches, deductible, worked, late, under }) => {
    const p = oneDay(DAY_SHIFT, punches);
    expect(p.deductibleMinutes).toBe(deductible);
    expect(p.workedMinutes).toBe(worked);
    expect(p.lateUndertimeDeduction).toBe(minutePay(SALARY_24K, deductible));
    expect(p.reviewDays).toBe(1);
    expect(p.absentDays).toBe(0);
    if (late !== undefined) expect(p.lateMinutes).toBe(late);
    if (under !== undefined) expect(p.undertimeMinutes).toBe(under);
    const reversed = oneDay(DAY_SHIFT, [...punches].reverse());
    expect([reversed.deductibleMinutes, reversed.workedMinutes, reversed.lateUndertimeDeduction, reversed.reviewDays]).toEqual([deductible, worked, p.lateUndertimeDeduction, 1]);
  });

  it('on a split day the deductible minutes can exceed late + undertime, which stay first in and last out', () => {
    const p = oneDay(DAY_SHIFT, [[T('09:00'), T('11:00')], [T('15:00'), T('18:00')]]);
    expect([p.lateMinutes, p.undertimeMinutes, p.deductibleMinutes]).toEqual([0, 0, 180]);
  });

  it('a night shift split day deducts the gap, with a missing time out imputed to 07:00', () => {
    // 22:00-00:00 and 04:00-: covered 22-24 (120) and 04-07 (180). Missed 00-02 (120) and 03-04 (60).
    const p = oneDay(NIGHT_SHIFT, [[T('22:00'), T('00:00', true)], [T('04:00', true), null]]);
    expect([p.deductibleMinutes, p.workedMinutes, p.reviewDays, p.undertimeMinutes]).toEqual([180, 300, 1, 0]);
  });

  it('each split day is one review day, however many logs it has', () => {
    const days = period('2026-06-01', '2026-06-03');
    const logs = [
      logOf('2026-06-01', [T('09:00'), T('11:00')]),
      logOf('2026-06-01', [T('12:00'), T('14:00')]),
      logOf('2026-06-01', [T('15:00'), T('18:00')]),
      logOf('2026-06-02', [T('09:00'), T('12:00')]),
      logOf('2026-06-02', [T('13:00'), T('18:00')]),
      logOf('2026-06-03', [T('09:00'), T('18:00')]),
    ];
    const p = pay(SALARY_24K, days, logs);
    expect(p.reviewDays).toBe(2);
    expect(p.absentDays).toBe(0);
  });
});

describe('deduction policy: minute-by-minute oracle over several logs', () => {
  const SETS = 1200;

  it.each(SHIFTS)('%s shift: deductible, worked, money and review match the oracle for random sets of two and three logs', (_name, shift) => {
    const failures: unknown[] = [];
    let touching = 0;
    const sets = logSets(shift, SETS, 4401 + toMinutes(shift.start));
    for (const [index, set] of sets.entries()) {
      const o = oracleLogs(shift, set.effective);
      for (const salary of [SALARY_24K, SALARY_60K]) {
        const p = oneDay(shift, set.punches, salary);
        const bad: Record<string, unknown> = {};
        if (p.deductibleMinutes !== o.missed) bad.deductibleMinutes = [p.deductibleMinutes, o.missed];
        if (p.workedMinutes !== o.worked) bad.workedMinutes = [p.workedMinutes, o.worked];
        if (p.lateUndertimeDeduction !== minutePay(salary, o.missed)) bad.money = [String(p.lateUndertimeDeduction), String(minutePay(salary, o.missed))];
        if (p.absentDays !== 0 || p.absenceDeduction !== 0n) bad.absence = [p.absentDays, String(p.absenceDeduction)];
        if (p.reviewDays !== 1) bad.reviewDays = p.reviewDays;
        if (set.touchesShift) {
          if (p.lateMinutes !== Math.max(0, set.firstIn)) bad.lateMinutes = [p.lateMinutes, Math.max(0, set.firstIn)];
          if (p.undertimeMinutes !== Math.max(0, SPAN - set.lastOut)) bad.undertimeMinutes = [p.undertimeMinutes, Math.max(0, SPAN - set.lastOut)];
        }
        if (Object.keys(bad).length > 0) failures.push({ set: index, salary: String(salary), logs: set.punches, bad });
      }
      if (set.touchesShift) touching += 1;
    }
    expect(sets).toHaveLength(SETS);
    expect(touching).toBeGreaterThan(SETS / 3);
    expect(failures.slice(0, 3)).toEqual([]);
  });

  it.each(SHIFTS)('%s shift: invariants hold (480, one absence at most, order, adding a log, each split day one review day)', (_name, shift) => {
    const cap = pay(SALARY_38K, [day(WED, { shift })], []).absenceDeduction;
    const failures: unknown[] = [];
    const key = (p: PayLines) => [p.deductibleMinutes, p.workedMinutes, p.lateUndertimeDeduction, p.lateMinutes, p.undertimeMinutes, p.reviewDays, p.netPay];
    for (const [index, set] of logSets(shift, SETS, 9001 + toMinutes(shift.start)).entries()) {
      const full = oneDay(shift, set.punches, SALARY_38K);
      if (full.workedMinutes + full.deductibleMinutes !== 480) failures.push({ set: index, rule: 'worked + deductible', value: full.workedMinutes + full.deductibleMinutes });
      if (full.lateUndertimeDeduction > cap) failures.push({ set: index, rule: 'more than one absence', value: String(full.lateUndertimeDeduction) });
      if (full.reviewDays !== 1) failures.push({ set: index, rule: 'review days', value: full.reviewDays });

      const reversed = oneDay(shift, [...set.punches].reverse(), SALARY_38K);
      const rotated = oneDay(shift, [...set.punches.slice(1), set.punches[0] as Punch], SALARY_38K);
      if (JSON.stringify(key(reversed).map(String)) !== JSON.stringify(key(full).map(String))) failures.push({ set: index, rule: 'reversed order differs', a: key(full).map(String), b: key(reversed).map(String) });
      if (JSON.stringify(key(rotated).map(String)) !== JSON.stringify(key(full).map(String))) failures.push({ set: index, rule: 'rotated order differs' });

      // Every smaller non-empty subset of the logs deducts at least as much and works at most as much.
      const n = set.punches.length;
      for (let mask = 1; mask < (1 << n) - 1; mask += 1) {
        const subset = set.punches.filter((_, i) => (mask & (1 << i)) !== 0);
        const smaller = oneDay(shift, subset, SALARY_38K);
        if (full.deductibleMinutes > smaller.deductibleMinutes || full.lateUndertimeDeduction > smaller.lateUndertimeDeduction || full.workedMinutes < smaller.workedMinutes || full.netPay < smaller.netPay) {
          failures.push({ set: index, rule: 'adding a log raised the deduction', mask, full: key(full).map(String), smaller: key(smaller).map(String) });
        }
      }
    }
    expect(failures.slice(0, 3)).toEqual([]);
  });
});

describe('deduction policy: approved paid leave takes precedence over attendance deductions', () => {
  const PAID = { leave: 'paid' as const };
  const EDGES = [-60, -1, 0, 1, 30, 120, 239, 240, 270, 300, 301, 400, 539, 540, 600];
  const WITH_LEAVE: [string, ShiftTimes][] = [
    ['day', DAY_SHIFT],
    ['mid', MID_SHIFT],
  ];

  it.each(WITH_LEAVE)('%s shift: no deduction, raw minutes kept, one review day and the same net pay as staying on leave', (_name, shift) => {
    const start = toMinutes(shift.start);
    const failures: unknown[] = [];
    let checked = 0;
    for (const salary of [SALARY_24K, SALARY_38K]) {
      const stay = dayWith(shift, [], { salary, overrides: PAID });
      for (let i = 0; i < EDGES.length; i += 1) {
        for (let j = i + 1; j < EDGES.length; j += 1) {
          const a = EDGES[i] as number;
          const b = EDGES[j] as number;
          const o = oracle(shift, start + a, start + b);
          const p = dayWith(shift, [[start + a, start + b]], { salary, overrides: PAID });
          checked += 1;
          const bad: Record<string, unknown> = {};
          if (p.deductibleMinutes !== 0 || p.lateUndertimeDeduction !== 0n) bad.deduction = [p.deductibleMinutes, String(p.lateUndertimeDeduction)];
          if (p.absentDays !== 0 || p.absenceDeduction !== 0n) bad.absence = [p.absentDays, String(p.absenceDeduction)];
          if (p.workedMinutes !== o.worked) bad.workedMinutes = [p.workedMinutes, o.worked];
          if (a < o.span && b > 0) {
            if (p.lateMinutes !== Math.max(0, a)) bad.lateMinutes = [p.lateMinutes, Math.max(0, a)];
            if (p.undertimeMinutes !== Math.max(0, o.span - b)) bad.undertimeMinutes = [p.undertimeMinutes, Math.max(0, o.span - b)];
          }
          if (p.reviewDays !== 1) bad.reviewDays = p.reviewDays;
          if (p.grossPay !== stay.grossPay || p.netPay !== stay.netPay || p.withholdingTax !== stay.withholdingTax) bad.net = [String(p.netPay), String(stay.netPay)];
          if (Object.keys(bad).length > 0) failures.push({ salary: String(salary), in: a, out: b, bad });
        }
      }
    }
    expect(checked).toBeGreaterThan(150);
    expect(failures.slice(0, 3)).toEqual([]);
  });

  it.each(WITH_LEAVE)('%s shift: split and missing-out logs on a leave day deduct nothing and count one review day', (_name, shift) => {
    const stay = dayWith(shift, [], { overrides: PAID });
    const failures: unknown[] = [];
    for (const [index, set] of logSets(shift, 300, 515 + toMinutes(shift.start)).entries()) {
      const o = oracleLogs(shift, set.effective);
      const p = dayWith(shift, set.punches, { overrides: PAID });
      if (p.deductibleMinutes !== 0 || p.lateUndertimeDeduction !== 0n || p.absentDays !== 0 || p.reviewDays !== 1 || p.workedMinutes !== o.worked || p.netPay !== stay.netPay) {
        failures.push({ set: index, logs: set.punches, got: [p.deductibleMinutes, String(p.lateUndertimeDeduction), p.absentDays, p.reviewDays, p.workedMinutes, String(p.netPay)], worked: o.worked, stay: String(stay.netPay) });
      }
    }
    expect(failures.slice(0, 3)).toEqual([]);
  });

  it('a missing time out on a leave day is imputed to the shift end and flagged once', () => {
    const p = dayWith(DAY_SHIFT, [[T('10:00'), null]], { overrides: PAID });
    expect([p.deductibleMinutes, p.lateMinutes, p.undertimeMinutes, p.workedMinutes, p.reviewDays, p.lateUndertimeDeduction]).toEqual([0, 60, 0, 420, 1, 0n]);
  });

  it('paid leave with no log is not flagged, and costs nothing', () => {
    const p = dayWith(DAY_SHIFT, [], { overrides: PAID });
    expect([p.reviewDays, p.absentDays, p.deductibleMinutes, p.lateUndertimeDeduction, p.absenceDeduction]).toEqual([0, 0, 0, 0n, 0n]);
    expect(p.basicPay).toBe(1_200_000n);
  });

  it('approved overtime is still paid on a leave day', () => {
    // In 10:00, out 19:30, OT 18:00-19:30 approved: 90 paid OT minutes at 125%. 90 x 229.885 x 1.25 = 25,862.07.
    const p = dayWith(DAY_SHIFT, [[T('10:00'), T('19:30')]], { overrides: PAID, overtime: [[T('18:00'), T('19:30')]] });
    const control = dayWith(DAY_SHIFT, [[T('10:00'), T('19:30')]], { overtime: [[T('18:00'), T('19:30')]] });
    expect(p.overtimeMinutes).toBe(90);
    expect(p.overtimePay).toBe(roundDiv(SALARY_24K * 12n * 90n * 125n, 261n * 480n * 100n));
    expect(p.overtimePay).toBe(25_862n);
    expect(p.overtimePay).toBe(control.overtimePay);
    expect([p.deductibleMinutes, p.lateUndertimeDeduction, p.lateMinutes, p.reviewDays]).toEqual([0, 0n, 60, 1]);
    expect(p.grossPay).toBe(p.basicPay + p.overtimePay);
  });

  it('the night premium is still paid for the minutes worked on a leave day', () => {
    // Night shift, in 22:00, out 07:00: paid minutes in 22:00-06:00 are 22-02 (240) and 03-06 (180) = 420.
    // 420 x 229.885 x 10% = 9,655.17
    const full = dayWith(NIGHT_SHIFT, [[T('22:00'), T('07:00', true)]], { overrides: PAID });
    expect([full.nightMinutes, full.workedMinutes, full.deductibleMinutes, full.reviewDays]).toEqual([420, 480, 0, 1]);
    expect(full.nightPremium).toBe(roundDiv(SALARY_24K * 12n * 420n, 261n * 480n * 10n));
    expect(full.nightPremium).toBe(9_655n);
    expect(full.grossPay).toBe(full.basicPay + full.nightPremium);
    // In 23:00, out 05:00: 23-02 (180) and 03-05 (120) = 300 night minutes, nothing deducted.
    const partial = dayWith(NIGHT_SHIFT, [[T('23:00'), T('05:00', true)]], { overrides: PAID });
    const control = dayWith(NIGHT_SHIFT, [[T('23:00'), T('05:00', true)]]);
    expect([partial.nightMinutes, partial.deductibleMinutes, partial.lateUndertimeDeduction]).toEqual([300, 0, 0n]);
    expect(partial.nightPremium).toBe(control.nightPremium);
    expect(partial.lateMinutes).toBe(60);
    expect(partial.undertimeMinutes).toBe(120);
  });

  it('a holiday keeps its premium rules and has no deduction, and the leave day is flagged', () => {
    const p = dayWith(DAY_SHIFT, [[T('10:00'), T('18:00')]], { overrides: { ...PAID, holiday: 'regular' } });
    const control = dayWith(DAY_SHIFT, [[T('10:00'), T('18:00')]], { overrides: { holiday: 'regular' } });
    expect([p.holidayMinutes, p.holidayPay]).toEqual([420, 96_552n]);
    expect([p.holidayMinutes, p.holidayPay, p.grossPay, p.netPay]).toEqual([control.holidayMinutes, control.holidayPay, control.grossPay, control.netPay]);
    expect([p.lateUndertimeDeduction, p.absentDays, p.deductibleMinutes]).toEqual([0n, 0, 0]);
    expect(p.reviewDays).toBe(1);
  });

  it('a rest day keeps its rules: no pay for the log, approved overtime paid at 169%, nothing deducted', () => {
    // OT 10:00-12:00 on a rest day: 120 minutes x 229.885 x 1.69 = 46,620.69
    const options = { overtime: [[T('10:00'), T('12:00')]] as [number, number][] };
    const p = dayWith(DAY_SHIFT, [[T('09:30'), T('17:00')]], { ...options, overrides: { ...PAID, restDay: true } });
    const control = dayWith(DAY_SHIFT, [[T('09:30'), T('17:00')]], { ...options, overrides: { restDay: true } });
    expect(p.overtimeMinutes).toBe(120);
    expect(p.overtimePay).toBe(roundDiv(SALARY_24K * 12n * 120n * 169n, 261n * 480n * 100n));
    expect(p.overtimePay).toBe(46_621n);
    expect([p.workedMinutes, p.overtimePay, p.grossPay, p.netPay]).toEqual([control.workedMinutes, control.overtimePay, control.grossPay, control.netPay]);
    expect([p.workedMinutes, p.lateUndertimeDeduction, p.absentDays, p.deductibleMinutes]).toEqual([0, 0n, 0, 0]);
    expect(p.reviewDays).toBe(1);
  });

  it('only the leave day is affected inside a period (hand-derived, salary 24,000)', () => {
    // Mon 1 June: paid leave with a 12:00-12:30 log. Tue: full day. Wed: absent, no leave.
    const days = period('2026-06-01', '2026-06-03', { leave: { '2026-06-01': 'paid' } });
    const withLog = pay(SALARY_24K, days, [logOf('2026-06-01', [T('12:00'), T('12:30')]), logOf('2026-06-02', [T('09:00'), T('18:00')])]);
    const staying = pay(SALARY_24K, days, [logOf('2026-06-02', [T('09:00'), T('18:00')])]);
    expect([withLog.deductibleMinutes, withLog.lateUndertimeDeduction, withLog.reviewDays]).toEqual([0, 0n, 1]);
    expect(withLog.absentDays).toBe(1); // Wednesday only
    expect(withLog.absenceDeduction).toBe(dayPay(SALARY_24K, 1));
    expect(withLog.grossPay).toBe(staying.grossPay);
    expect(withLog.netPay).toBe(staying.netPay);
    expect(staying.reviewDays).toBe(0);
  });

  it('unpaid leave is unchanged: an absence even with a log, no attendance deduction, flagged', () => {
    for (const punch of [[T('09:00'), T('18:00')], [T('12:00'), T('12:30')], [T('19:00'), T('19:30')]] as Punch[]) {
      const p = dayWith(DAY_SHIFT, [punch], { overrides: { leave: 'unpaid' } });
      const stay = dayWith(DAY_SHIFT, [], { overrides: { leave: 'unpaid' } });
      expect([p.absentDays, p.absenceDeduction, p.deductibleMinutes, p.lateUndertimeDeduction, p.workedMinutes, p.reviewDays]).toEqual([1, 110_345n, 0, 0n, 0, 1]);
      expect(p.netPay).toBe(stay.netPay);
      expect(stay.reviewDays).toBe(0);
    }
  });
});

describe('deduction policy: holidays, rest days and leave keep the existing rules', () => {
  it('a regular holiday worked late has no deduction and pays only the minutes worked', () => {
    const p = oneDay(DAY_SHIFT, [[T('10:00'), T('18:00')]], SALARY_24K, { holiday: 'regular' });
    expect(p.lateUndertimeDeduction).toBe(0n);
    expect(p.absenceDeduction).toBe(0n);
    expect(p.absentDays).toBe(0);
    // 420 paid minutes (10-13 and 14-18) x 229.885 centavos x 100% = 96,551.72
    expect(p.holidayMinutes).toBe(420);
    expect(p.holidayPay).toBe(96_552n);
  });

  it('a special day worked early out gets 30% on the minutes worked and no deduction', () => {
    const p = oneDay(DAY_SHIFT, [[T('09:00'), T('12:00')]], SALARY_24K, { holiday: 'special' });
    expect(p.lateUndertimeDeduction).toBe(0n);
    // 180 paid minutes x 229.885 x 30% = 12,413.79
    expect(p.holidayMinutes).toBe(180);
    expect(p.holidayPay).toBe(12_414n);
  });

  it('a holiday with no log is never an absence and costs nothing', () => {
    const p = pay(SALARY_24K, [day(WED, { holiday: 'regular' })], []);
    expect([p.absentDays, p.absenceDeduction, p.lateUndertimeDeduction, p.holidayPay, p.deductibleMinutes]).toEqual([0, 0n, 0n, 0n, 0]);
    expect(p.basicPay).toBe(1_200_000n);
  });

  it('a holiday worked with a missing time out has no deduction and is flagged for review', () => {
    const p = oneDay(DAY_SHIFT, [[T('09:00'), null]], SALARY_24K, { holiday: 'regular' });
    expect(p.lateUndertimeDeduction).toBe(0n);
    expect(p.reviewDays).toBe(1);
  });

  it('a rest-day log with no approved OT earns nothing and deducts nothing', () => {
    const p = oneDay(DAY_SHIFT, [[T('09:30'), T('17:00')]], SALARY_24K, { restDay: true });
    expect(p.lateUndertimeDeduction).toBe(0n);
    expect(p.absenceDeduction).toBe(0n);
    expect(p.absentDays).toBe(0);
    expect(p.workedMinutes).toBe(0);
    expect(p.overtimePay).toBe(0n);
    expect(p.grossPay).toBe(p.basicPay);
  });

  it('a rest day with no log is not an absence', () => {
    const p = pay(SALARY_24K, [day(WED, { restDay: true })], []);
    expect([p.absentDays, p.absenceDeduction, p.deductibleMinutes]).toEqual([0, 0n, 0]);
  });

  it('approved paid leave with no log is not an absence and not a deduction', () => {
    const p = pay(SALARY_24K, [day(WED, { leave: 'paid' })], []);
    expect([p.absentDays, p.absenceDeduction, p.lateUndertimeDeduction, p.deductibleMinutes]).toEqual([0, 0n, 0n, 0]);
    expect(p.basicPay).toBe(1_200_000n);
  });

  it('approved unpaid leave with no log is one absence at the daily rate', () => {
    const p = pay(SALARY_24K, [day(WED, { leave: 'unpaid' })], []);
    expect([p.absentDays, p.absenceDeduction, p.lateUndertimeDeduction]).toEqual([1, 110_345n, 0n]);
  });

  it('approved unpaid leave beats a log on a workday: same lines as no log, flagged for review', () => {
    const withLog = oneDay(DAY_SHIFT, [[T('09:00'), T('18:00')]], SALARY_24K, { leave: 'unpaid' });
    expect([withLog.absentDays, withLog.absenceDeduction, withLog.lateUndertimeDeduction, withLog.deductibleMinutes, withLog.reviewDays]).toEqual([1, 110_345n, 0n, 0, 1]);
    expect(withLog.workedMinutes).toBe(0);
  });
});

describe('deduction policy: several days, one rounding per line', () => {
  it('rounds the late/undertime line and the absence line once, not per day (salary 24,000)', () => {
    // Per-day rounding would give 103,448 + 55,172 = 158,620 and 3 x 110,345 = 331,035.
    // Rounding once: 690 x 229.8850574... = 158,620.69 -> 158,621 and 3 x 110,344.83 = 331,034.48 -> 331,034.
    const days = period('2026-06-01', '2026-06-15');
    const punches: Record<string, Punch> = {
      '2026-06-01': [T('09:00'), T('18:00')],
      '2026-06-02': [T('12:00'), T('12:30')],
      '2026-06-03': [T('14:00'), T('18:00')],
      // 4, 5 and 8 June: no log, three absences
      '2026-06-09': [T('09:00'), T('18:00')],
      '2026-06-10': [T('09:00'), T('18:00')],
      '2026-06-11': [T('09:00'), T('18:00')],
      '2026-06-12': [T('09:00'), T('18:00')],
      '2026-06-15': [T('09:00'), T('18:00')],
    };
    const logs = Object.entries(punches).map(([d, p]) => logOf(d, p));
    const p = pay(SALARY_24K, days, logs);
    expect(p.deductibleMinutes).toBe(690);
    expect(p.absentDays).toBe(3);
    expect(p.lateUndertimeDeduction).toBe(158_621n);
    expect(p.absenceDeduction).toBe(331_034n);
    expect(p.lateUndertimeDeduction).toBe(minutePay(SALARY_24K, 690));
    expect(p.absenceDeduction).toBe(dayPay(SALARY_24K, 3));
    expect(p.basicPay).toBe(1_200_000n);
    expect(p.grossPay).toBe(710_345n);
    expect(p.taxablePay).toBe(610_345n);
    expect(p.withholdingTax).toBe(0n);
    expect(p.netPay).toBe(610_345n);
  });

  it('carries a hand-derived period through gross, tax and net (salary 60,000)', () => {
    // Pesos: 60,000 x 12 / 261 = 2,758.62069 a day, 5.7471264 a minute (574.71264 centavos).
    // 1 Mon full | 2 Tue in 09:30 (30) | 3 Wed in 09:30 (30) | 4 Thu 12:00-12:30 (450) | 5 Fri 14:00-18:00 (240)
    // 8 Mon absent | 9 Tue absent | 10 Wed paid leave, no log | 11 Thu out 17:00 (60)
    // 12 Fri regular holiday, full shift | 15 Mon full. 6-7 and 13-14 June are rest days.
    const days = period('2026-06-01', '2026-06-15', {
      holidays: { '2026-06-12': 'regular' },
      leave: { '2026-06-10': 'paid' },
    });
    const punches: Record<string, Punch> = {
      '2026-06-01': [T('09:00'), T('18:00')],
      '2026-06-02': [T('09:30'), T('18:00')],
      '2026-06-03': [T('09:30'), T('18:00')],
      '2026-06-04': [T('12:00'), T('12:30')],
      '2026-06-05': [T('14:00'), T('18:00')],
      '2026-06-11': [T('09:00'), T('17:00')],
      '2026-06-12': [T('09:00'), T('18:00')],
      '2026-06-15': [T('09:00'), T('18:00')],
    };
    const p = pay(
      SALARY_60K,
      days,
      Object.entries(punches).map(([d, x]) => logOf(d, x)),
    );

    // Minutes.
    expect(p.deductibleMinutes).toBe(30 + 30 + 450 + 240 + 60); // 810
    expect(p.lateMinutes).toBe(30 + 30 + 180 + 300); // 540
    expect(p.undertimeMinutes).toBe(330 + 60); // 390
    expect(p.absentDays).toBe(2);
    expect(p.holidayMinutes).toBe(480);
    expect(p.workedMinutes).toBe(480 + 450 + 450 + 30 + 240 + 420 + 480 + 480); // 3,030
    expect(p.reviewDays).toBe(0);

    // Lines, in centavos. 810 x 574.712644 = 465,517.24; 2 x 275,862.069 = 551,724.14; 480 x 574.712644 = 275,862.07.
    expect(p.basicPay).toBe(3_000_000n);
    expect(p.overtimePay).toBe(0n);
    expect(p.nightPremium).toBe(0n);
    expect(p.holidayPay).toBe(275_862n);
    expect(p.lateUndertimeDeduction).toBe(465_517n);
    expect(p.absenceDeduction).toBe(551_724n);

    // 3,000,000 + 275,862 - 465,517 - 551,724 = 2,258,621 (P22,586.21).
    expect(p.grossPay).toBe(2_258_621n);
    expect(p.sss).toBe(87_500n); // 5% of the 35,000 cap / 2
    expect(p.philhealth).toBe(75_000n); // 2.5% of 60,000 / 2
    expect(p.pagibig).toBe(10_000n);
    // Taxable 2,258,621 - 172,500 = 2,086,121. Bracket 16,667: 937.50 + 20% x (20,861.21 - 16,667) = 1,776.34.
    expect(p.taxablePay).toBe(2_086_121n);
    expect(p.withholdingTax).toBe(177_634n); // 93,750 + 0.2 x 419,421 = 177,634.2
    expect(p.netPay).toBe(1_908_487n); // 2,086,121 - 177,634
  });
});
