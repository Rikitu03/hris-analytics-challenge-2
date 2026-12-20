/**
 * Pure pay calculator for one employee and one pay period. It follows
 * docs/payroll-rules.md. Rates come from `PayrollSettings`, money is exact
 * rationals in centavos, and each pay line is rounded once, half-up.
 */
import { add, compare, mul, rational, roundHalfUp, ZERO } from './money.js';
import type {
  CalculatePeriodPay,
  DayInput,
  EmployeePeriodInput,
  LogEntry,
  OvertimeEntry,
  PayLines,
  PayrollSettings,
  Rational,
  TaxBracket,
} from './types.js';

/** Semi-monthly payroll: two periods per month. */
const PERIODS_PER_MONTH = 2n;
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/**
 * Half-open interval in exact milliseconds since the Unix epoch. Durations
 * are floored to whole minutes only after the overlap is measured, so a
 * timestamp's seconds never round in the employee's disfavour.
 */
type Interval = readonly [number, number];

function clockMinutes(time: string): number {
  const match = /^(\d{2}):(\d{2})(?::(\d{2}))?$/.exec(time);
  if (!match) throw new TypeError(`Invalid time: ${time}`);
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Milliseconds since the epoch at `date` 00:00 Manila time (UTC+08:00). */
function manilaMidnight(date: string): number {
  const ms = Date.parse(`${date}T00:00:00+08:00`);
  if (Number.isNaN(ms)) throw new TypeError(`Invalid date: ${date}`);
  return ms;
}

/** Whole minutes in a duration, floored. Negative durations count as 0. */
function wholeMinutes(ms: number): number {
  return ms > 0 ? Math.floor(ms / MINUTE_MS) : 0;
}

function length([from, to]: Interval): number {
  return Math.max(0, to - from);
}

/** Total length of the intervals in whole minutes, floored once after summing exact milliseconds. */
function totalMinutes(intervals: readonly Interval[]): number {
  return wholeMinutes(intervals.reduce((sum, interval) => sum + length(interval), 0));
}

function intersect(a: readonly Interval[], b: readonly Interval[]): Interval[] {
  const out: Interval[] = [];
  for (const [aFrom, aTo] of a) {
    for (const [bFrom, bTo] of b) {
      const from = Math.max(aFrom, bFrom);
      const to = Math.min(aTo, bTo);
      if (to > from) out.push([from, to]);
    }
  }
  return out;
}

function subtract(intervals: readonly Interval[], [cutFrom, cutTo]: Interval): Interval[] {
  const out: Interval[] = [];
  for (const [from, to] of intervals) {
    if (cutTo <= from || cutFrom >= to) {
      out.push([from, to]);
      continue;
    }
    if (cutFrom > from) out.push([from, cutFrom]);
    if (cutTo < to) out.push([cutTo, to]);
  }
  return out;
}

/** Merges overlapping intervals so overlapping overtime requests are not counted twice. */
function union(intervals: readonly Interval[]): Interval[] {
  const sorted = intervals.filter((i) => length(i) > 0).sort((a, b) => a[0] - b[0]);
  const out: [number, number][] = [];
  for (const [from, to] of sorted) {
    const last = out[out.length - 1];
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/** Scheduled shift and break for a shift date. Times before the start roll to the next day. */
function scheduleFor(day: DayInput): { shift: Interval; break: Interval } {
  const midnight = manilaMidnight(day.date);
  const start = clockMinutes(day.shift.start);
  const end = clockMinutes(day.shift.end);
  const breakStart = clockMinutes(day.shift.breakStart);
  const shiftStart = midnight + start * MINUTE_MS;
  const shiftEnd = midnight + end * MINUTE_MS + (end <= start ? DAY_MS : 0);
  const breakFrom = midnight + breakStart * MINUTE_MS + (breakStart < start ? DAY_MS : 0);
  return { shift: [shiftStart, shiftEnd], break: [breakFrom, breakFrom + day.shift.breakMinutes * MINUTE_MS] };
}

/**
 * Scheduled paid minutes not covered by the day's attendance: before, between
 * and after the logs. The unpaid break is never counted, and each uncovered
 * minute counts once, so a day can't exceed the shift's paid minutes. Each
 * uncovered window is floored on its own.
 */
function missedPaidMinutes(schedule: { shift: Interval; break: Interval }, clockedIn: readonly Interval[]): number {
  const uncovered = clockedIn.reduce<Interval[]>((windows, log) => subtract(windows, log), [schedule.shift]);
  return uncovered.reduce((sum, window) => sum + totalMinutes(subtract([window], schedule.break)), 0);
}

/** Night-premium windows that can touch a shift date's shift or overtime. */
function nightWindows(date: string, settings: PayrollSettings): Interval[] {
  const from = clockMinutes(settings.nightPremium.from);
  const to = clockMinutes(settings.nightPremium.to);
  const windows: Interval[] = [];
  for (let offset = -1; offset <= 1; offset++) {
    const midnight = manilaMidnight(date) + offset * DAY_MS;
    windows.push([midnight + from * MINUTE_MS, midnight + to * MINUTE_MS + (to <= from ? DAY_MS : 0)]);
  }
  return windows;
}

function max(a: Rational, b: Rational): Rational {
  return compare(a, b) >= 0 ? a : b;
}

function overtimeMultiplier(day: DayInput, settings: PayrollSettings): Rational {
  const { regularDay, restDayOrSpecialDay, regularHoliday } = settings.overtimeMultipliers;
  let multiplier = regularDay;
  if (day.restDay || day.holiday === 'special') multiplier = max(multiplier, restDayOrSpecialDay);
  if (day.holiday === 'regular') multiplier = max(multiplier, regularHoliday);
  return multiplier;
}

/** Withholding tax on rounded taxable pay, rounded once. Zero below the first bracket or below zero. */
export function computeWithholdingTax(taxableCentavos: bigint, brackets: readonly TaxBracket[]): bigint {
  if (taxableCentavos <= 0n) return 0n;
  let row: TaxBracket | undefined;
  for (const bracket of brackets) {
    if (taxableCentavos >= bracket.overCentavos) row = bracket;
  }
  if (!row) return 0n;
  const tax = add(rational(row.baseTaxCentavos), mul(row.rate, rational(taxableCentavos - row.overCentavos)));
  return compare(tax, ZERO) > 0 ? roundHalfUp(tax) : 0n;
}

/** One attendance punch pair in epoch milliseconds. */
interface Punch {
  timeIn: number;
  timeOut: number | null;
}

/** Groups logs by shift date. A date with more than one log is a split day. */
function logsByShiftDate(logs: readonly LogEntry[]): Map<string, Punch[]> {
  const byDate = new Map<string, Punch[]>();
  for (const log of logs) {
    const punches = byDate.get(log.shiftDate) ?? [];
    punches.push({ timeIn: log.timeIn.getTime(), timeOut: log.timeOut ? log.timeOut.getTime() : null });
    byDate.set(log.shiftDate, punches);
  }
  return byDate;
}

/**
 * A shift date's attendance. Each log is its own interval, with a missing time
 * out imputed to the scheduled shift end. Only the union of those intervals is
 * clocked-in time, so a gap between punches is never paid.
 */
function attendanceFor(punches: readonly Punch[], shiftEnd: number) {
  const ends = punches.map((p) => p.timeOut ?? shiftEnd);
  return {
    clockedIn: union(punches.map((p, i): Interval => [p.timeIn, ends[i]!])),
    firstIn: Math.min(...punches.map((p) => p.timeIn)),
    lastOut: Math.max(...ends),
  };
}

function groupApproved(overtime: readonly OvertimeEntry[]): Map<string, Interval[]> {
  const byDate = new Map<string, Interval[]>();
  for (const entry of overtime) {
    if (entry.status !== 'approved') continue;
    const list = byDate.get(entry.shiftDate) ?? [];
    list.push([entry.startAt.getTime(), entry.endAt.getTime()]);
    byDate.set(entry.shiftDate, list);
  }
  return byDate;
}

export const calculatePeriodPay: CalculatePeriodPay = (input: EmployeePeriodInput, settings: PayrollSettings): PayLines => {
  const salary = input.monthlySalaryCentavos;
  const dailyRate = rational(salary * 12n, BigInt(settings.workdaysPerYear));
  const minuteRate = rational(salary * 12n, BigInt(settings.workdaysPerYear * settings.paidHoursPerDay * 60));

  const logs = logsByShiftDate(input.logs);
  const approvedOvertime = groupApproved(input.overtime);

  let scheduledWorkdays = 0;
  let employedWorkdays = 0;
  let employedDays = 0;
  let workedMinutes = 0;
  let lateMinutes = 0;
  let undertimeMinutes = 0;
  let deductibleMinutes = 0;
  let absentDays = 0;
  let overtimeMinutes = 0;
  let nightMinutes = 0;
  let holidayMinutes = 0;
  let reviewDays = 0;
  let overtimeUnits = ZERO; // minutes × multiplier
  let holidayUnits = ZERO; // minutes × premium

  for (const day of input.days) {
    if (!day.restDay) scheduledWorkdays++;
    if (!day.employed) continue;
    employedDays++;
    if (!day.restDay) employedWorkdays++;

    const schedule = scheduleFor(day);
    const [shiftStart, shiftEnd] = schedule.shift;
    const nightWindow = nightWindows(day.date, settings);
    const dayPunches = logs.get(day.date);
    // One review flag per day: a missing time out, split logs, or any log under approved leave.
    const missingOut = dayPunches?.some((p) => p.timeOut === null) ?? false;
    const split = (dayPunches?.length ?? 0) > 1;
    if (dayPunches && (missingOut || split || day.leave)) reviewDays++;
    // Unpaid leave acts only on a scheduled non-holiday workday. There it is an absence even with
    // a log, and the log and its overtime earn nothing. On a holiday or rest day it has nothing to act on.
    const unpaidLeaveApplies = day.leave === 'unpaid' && !day.restDay && !day.holiday;
    const punches = unpaidLeaveApplies ? undefined : dayPunches;

    if (!punches) {
      if (!day.restDay && !day.holiday && day.leave !== 'paid') absentDays++;
    } else {
      const { clockedIn, firstIn, lastOut } = attendanceFor(punches, shiftEnd);

      if (!day.restDay) {
        const paid = subtract(intersect(clockedIn, [schedule.shift]), schedule.break);
        const paidMinutes = totalMinutes(paid);
        workedMinutes += paidMinutes;
        nightMinutes += totalMinutes(intersect(paid, nightWindow));
        if (day.holiday) {
          const premium = day.holiday === 'regular' ? settings.holidayPremium.regularHoliday : settings.holidayPremium.specialDay;
          holidayMinutes += paidMinutes;
          holidayUnits = add(holidayUnits, mul(premium, rational(BigInt(paidMinutes))));
        } else {
          // Late and undertime report the raw punch deviations. Only the scheduled paid minutes
          // missed cost money, and nothing is deducted on approved paid leave.
          lateMinutes += wholeMinutes(firstIn - shiftStart);
          undertimeMinutes += wholeMinutes(shiftEnd - lastOut);
          if (day.leave !== 'paid') deductibleMinutes += missedPaidMinutes(schedule, clockedIn);
        }
      }

      const requests = approvedOvertime.get(day.date);
      if (requests) {
        let paidOvertime = intersect(union(requests), clockedIn);
        if (!day.restDay) paidOvertime = subtract(paidOvertime, schedule.shift);
        const minutes = totalMinutes(paidOvertime);
        overtimeMinutes += minutes;
        nightMinutes += totalMinutes(intersect(paidOvertime, nightWindow));
        overtimeUnits = add(overtimeUnits, mul(overtimeMultiplier(day, settings), rational(BigInt(minutes))));
      }
    }
  }

  const fullBasic = rational(salary, PERIODS_PER_MONTH);
  const basicExact =
    scheduledWorkdays > 0
      ? mul(fullBasic, rational(BigInt(employedWorkdays), BigInt(scheduledWorkdays)))
      : mul(fullBasic, rational(BigInt(employedDays), BigInt(Math.max(1, input.days.length))));

  const basicPay = roundHalfUp(basicExact);
  const overtimePay = roundHalfUp(mul(minuteRate, overtimeUnits));
  const nightPremium = roundHalfUp(mul(mul(minuteRate, settings.nightPremium.rate), rational(BigInt(nightMinutes))));
  const holidayPay = roundHalfUp(mul(minuteRate, holidayUnits));
  const lateUndertimeDeduction = roundHalfUp(mul(minuteRate, rational(BigInt(deductibleMinutes))));
  const absenceDeduction = roundHalfUp(mul(dailyRate, rational(BigInt(absentDays))));
  const grossPay = basicPay + overtimePay + nightPremium + holidayPay - lateUndertimeDeduction - absenceDeduction;

  const contributes = employedDays > 0;
  const sssBase = salary < settings.sss.monthlySalaryCapCentavos ? salary : settings.sss.monthlySalaryCapCentavos;
  const { monthlySalaryFloorCentavos: floor, monthlySalaryCeilingCentavos: ceiling } = settings.philhealth;
  const philhealthBase = salary < floor ? floor : salary > ceiling ? ceiling : salary;
  const sss = contributes ? roundHalfUp(mul(settings.sss.rate, rational(sssBase, PERIODS_PER_MONTH))) : 0n;
  const philhealth = contributes ? roundHalfUp(mul(settings.philhealth.rate, rational(philhealthBase, PERIODS_PER_MONTH))) : 0n;
  const pagibig = contributes ? settings.pagibigPerPeriodCentavos : 0n;

  const taxablePay = grossPay - sss - philhealth - pagibig;
  const withholdingTax = computeWithholdingTax(taxablePay, settings.withholdingTax);
  const netPay = taxablePay - withholdingTax;

  return {
    basicPay,
    overtimePay,
    nightPremium,
    holidayPay,
    lateUndertimeDeduction,
    absenceDeduction,
    grossPay,
    sss,
    philhealth,
    pagibig,
    taxablePay,
    withholdingTax,
    netPay,
    workedMinutes,
    lateMinutes,
    undertimeMinutes,
    deductibleMinutes,
    absentDays,
    overtimeMinutes,
    nightMinutes,
    holidayMinutes,
    reviewDays,
  };
};
