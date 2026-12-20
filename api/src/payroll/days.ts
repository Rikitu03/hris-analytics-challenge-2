import { daysInRange, isoWeekday } from '../lib/dates.js';
import type { DayInput, HolidayType, ShiftTimes } from './types.js';

/** One shift assignment. Dates are YYYY-MM-DD; rest days are ISO weekdays (1 = Monday ... 7 = Sunday). */
export interface AssignmentInput {
  effectiveFrom: string;
  effectiveTo: string | null;
  restDays: number[];
  shift: ShiftTimes;
}

/** One approved leave request. Dates are YYYY-MM-DD, both included. */
export interface LeaveInput {
  startDate: string;
  endDate: string;
  isPaid: boolean;
}

export interface DayBuilderInput {
  periodStart: string;
  periodEnd: string;
  hireDate: string;
  endDate: string | null;
  assignments: AssignmentInput[];
  /** Holiday type by YYYY-MM-DD. */
  holidays: Map<string, HolidayType>;
  /** Approved leaves only. */
  leaves: LeaveInput[];
}

/**
 * Pay can't be worked out for an employed day without a schedule. Thrown when
 * an employed day has no covering shift assignment, or there is no assignment
 * at all. `dates` lists the employed days with no schedule (empty only when
 * the employee has no assignment and no employed day in the period).
 */
export class UncoveredShiftDatesError extends Error {
  readonly dates: string[];

  constructor(dates: string[]) {
    super(
      dates.length > 0
        ? `Cannot build pay days: no shift assignment covers ${dates.join(', ')}.`
        : 'Cannot build pay days: the employee has no shift assignment.',
    );
    this.name = 'UncoveredShiftDatesError';
    this.dates = dates;
  }
}

const DAY_MS = 86_400_000;

function dayNumber(day: string): number {
  return Date.parse(`${day}T00:00:00Z`) / DAY_MS;
}

/** Days between `day` and the assignment's range; 0 when the assignment covers the day. */
function distance(day: number, from: number, to: number | null): number {
  if (day < from) return from - day;
  if (to !== null && day > to) return day - to;
  return 0;
}

/**
 * Picks the assignment for a day, with its distance (0 when it covers the day).
 *
 * - An assignment that covers the day wins. If several overlap, the one that started latest wins.
 * - Otherwise the nearest assignment by calendar-day distance to its range: before the first
 *   assignment that is the earliest, after the last one it is the latest, and in a gap the closer
 *   neighbour. A tie in a gap goes to the earlier assignment. The caller only accepts a nearest
 *   assignment for days outside employment (docs/payroll-rules.md, "Joining or leaving mid-period").
 */
function assignmentFor(
  day: number,
  sorted: { from: number; to: number | null; input: AssignmentInput }[],
): { assignment: AssignmentInput; distance: number } {
  let best = sorted[0]!;
  let bestDistance = distance(day, best.from, best.to);
  for (const candidate of sorted.slice(1)) {
    const d = distance(day, candidate.from, candidate.to);
    // `sorted` is ascending by start, so `<` keeps the earlier one on a gap tie,
    // and `d === 0` lets a later-starting covering assignment replace an earlier covering one.
    if (d < bestDistance || (d === 0 && bestDistance === 0)) {
      best = candidate;
      bestDistance = d;
    }
  }
  return { assignment: best.input, distance: bestDistance };
}

/**
 * Builds one `DayInput` per calendar day of the period, in order. Pure: no I/O.
 *
 * An employed day takes the assignment that covers it. A day outside
 * employment takes the nearest assignment, so proration can count scheduled
 * workdays. Throws `UncoveredShiftDatesError`, listing every such day, when an
 * employed day has no covering assignment: borrowing a neighbour's schedule
 * there could invent an absence.
 */
export function buildEmployeeDays(input: DayBuilderInput): DayInput[] {
  const hire = dayNumber(input.hireDate);
  const end = input.endDate === null ? Number.POSITIVE_INFINITY : dayNumber(input.endDate);
  const periodDays = daysInRange(input.periodStart, input.periodEnd);
  const isEmployed = (day: number) => hire <= day && day <= end;

  if (input.assignments.length === 0) {
    throw new UncoveredShiftDatesError(periodDays.filter((date) => isEmployed(dayNumber(date))));
  }
  const sorted = input.assignments
    .map((a) => ({ from: dayNumber(a.effectiveFrom), to: a.effectiveTo === null ? null : dayNumber(a.effectiveTo), input: a }))
    .sort((a, b) => a.from - b.from);
  const leaves = input.leaves.map((l) => ({ from: dayNumber(l.startDate), to: dayNumber(l.endDate), isPaid: l.isPaid }));
  const uncovered: string[] = [];

  const days = periodDays.map((date): DayInput => {
    const day = dayNumber(date);
    const employed = isEmployed(day);
    const { assignment, distance } = assignmentFor(day, sorted);
    if (employed && distance > 0) uncovered.push(date);
    const covering = leaves.filter((l) => l.from <= day && day <= l.to);
    const leave = covering.some((l) => l.isPaid) ? 'paid' : covering.length > 0 ? 'unpaid' : null;
    return {
      date,
      employed,
      restDay: assignment.restDays.includes(isoWeekday(date)),
      shift: { ...assignment.shift },
      holiday: input.holidays.get(date) ?? null,
      leave,
    };
  });
  if (uncovered.length > 0) throw new UncoveredShiftDatesError(uncovered);
  return days;
}
