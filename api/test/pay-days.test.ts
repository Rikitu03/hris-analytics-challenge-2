import { describe, expect, it } from 'vitest';
import { buildEmployeeDays, UncoveredShiftDatesError, type AssignmentInput, type DayBuilderInput } from '../src/payroll/days.js';
import type { HolidayType } from '../src/payroll/types.js';

// June 2026: the 1st is a Monday, so the 6th is a Saturday and the 7th a Sunday.
const DAY_SHIFT = { start: '09:00:00', end: '18:00:00', breakStart: '13:00:00', breakMinutes: 60 };
const NIGHT_SHIFT = { start: '22:00:00', end: '07:00:00', breakStart: '02:00:00', breakMinutes: 60 };

const weekdayShift = (overrides: Partial<AssignmentInput> = {}): AssignmentInput => ({
  effectiveFrom: '2026-01-01',
  effectiveTo: null,
  restDays: [6, 7],
  shift: DAY_SHIFT,
  ...overrides,
});

const input = (overrides: Partial<DayBuilderInput> = {}): DayBuilderInput => ({
  periodStart: '2026-06-01',
  periodEnd: '2026-06-15',
  hireDate: '2025-01-01',
  endDate: null,
  assignments: [weekdayShift()],
  holidays: new Map<string, HolidayType>(),
  leaves: [],
  ...overrides,
});

const byDate = (days: ReturnType<typeof buildEmployeeDays>) => new Map(days.map((d) => [d.date, d]));

describe('buildEmployeeDays', () => {
  it('returns one day per calendar day of the period, in order', () => {
    const days = buildEmployeeDays(input());
    expect(days).toHaveLength(15);
    expect(days[0]!.date).toBe('2026-06-01');
    expect(days[14]!.date).toBe('2026-06-15');
    expect(days.map((d) => d.date)).toEqual([...days.map((d) => d.date)].sort());
  });

  it('marks rest days from the assignment by ISO weekday', () => {
    const days = byDate(buildEmployeeDays(input()));
    expect(days.get('2026-06-05')!.restDay).toBe(false); // Friday
    expect(days.get('2026-06-06')!.restDay).toBe(true); // Saturday
    expect(days.get('2026-06-07')!.restDay).toBe(true); // Sunday
    expect(days.get('2026-06-08')!.restDay).toBe(false); // Monday
  });

  it('builds a plain employed working day with no holiday or leave', () => {
    const [first] = buildEmployeeDays(input());
    expect(first).toEqual({ date: '2026-06-01', employed: true, restDay: false, shift: DAY_SHIFT, holiday: null, leave: null });
  });

  it('switches shift and rest days when a new assignment starts mid-period', () => {
    const days = byDate(
      buildEmployeeDays(
        input({
          assignments: [
            weekdayShift({ effectiveTo: '2026-06-07' }),
            weekdayShift({ effectiveFrom: '2026-06-08', restDays: [1, 2], shift: NIGHT_SHIFT }),
          ],
        }),
      ),
    );
    expect(days.get('2026-06-07')!.shift).toEqual(DAY_SHIFT);
    expect(days.get('2026-06-07')!.restDay).toBe(true);
    expect(days.get('2026-06-08')!.shift).toEqual(NIGHT_SHIFT);
    expect(days.get('2026-06-08')!.restDay).toBe(true); // Monday is a rest day on the new assignment
    expect(days.get('2026-06-13')!.restDay).toBe(false); // Saturday is a workday on the new assignment
  });

  it('uses the earliest assignment for days before hire that precede the first assignment', () => {
    const days = buildEmployeeDays(
      input({
        hireDate: '2026-06-10',
        assignments: [weekdayShift({ effectiveFrom: '2026-06-10', restDays: [3], shift: NIGHT_SHIFT })],
      }),
    );
    const june3 = days.find((d) => d.date === '2026-06-03')!; // Wednesday, before the assignment
    expect(june3.shift).toEqual(NIGHT_SHIFT);
    expect(june3.restDay).toBe(true);
  });

  it('uses the latest assignment for days after leaving that follow the last assignment', () => {
    const days = byDate(
      buildEmployeeDays(
        input({
          endDate: '2026-06-05',
          assignments: [
            weekdayShift({ effectiveFrom: '2026-01-01', effectiveTo: '2026-03-31' }),
            weekdayShift({ effectiveFrom: '2026-04-01', effectiveTo: '2026-06-05', restDays: [7], shift: NIGHT_SHIFT }),
          ],
        }),
      ),
    );
    expect(days.get('2026-06-13')!.shift).toEqual(NIGHT_SHIFT);
    expect(days.get('2026-06-13')!.restDay).toBe(false); // Saturday works on the latest assignment
  });

  it('uses the closer neighbour for non-employed days in a gap, and the earlier one on a tie', () => {
    // A rehire on 10 June: the gap of 5–9 June is before the hire date, so it is not employed.
    const days = byDate(
      buildEmployeeDays(
        input({
          hireDate: '2026-06-10',
          assignments: [
            // Listed out of order on purpose: the builder sorts by start date.
            weekdayShift({ effectiveFrom: '2026-06-10', shift: NIGHT_SHIFT }),
            weekdayShift({ effectiveFrom: '2026-01-01', effectiveTo: '2026-06-04' }),
          ],
        }),
      ),
    );
    // Gap is June 5–9. June 5 is 1 day after the first, 5 before the second.
    expect(days.get('2026-06-05')!.shift).toEqual(DAY_SHIFT);
    // June 7 is 3 days from each: the tie goes to the earlier assignment.
    expect(days.get('2026-06-07')!.shift).toEqual(DAY_SHIFT);
    // June 8 is 4 days after the first, 2 before the second.
    expect(days.get('2026-06-08')!.shift).toEqual(NIGHT_SHIFT);
    expect(days.get('2026-06-09')!.shift).toEqual(NIGHT_SHIFT);
  });

  it('marks days before the hire date as not employed (a July 6 hire in a July 1–15 period)', () => {
    const days = buildEmployeeDays(
      input({
        periodStart: '2026-07-01',
        periodEnd: '2026-07-15',
        hireDate: '2026-07-06',
        assignments: [weekdayShift({ effectiveFrom: '2026-07-06' })],
      }),
    );
    expect(days.filter((d) => !d.employed).map((d) => d.date)).toEqual([
      '2026-07-01',
      '2026-07-02',
      '2026-07-03',
      '2026-07-04',
      '2026-07-05',
    ]);
    expect(days.find((d) => d.date === '2026-07-06')!.employed).toBe(true);
    // Days before the assignment still get the nearest shift and rest days.
    expect(days.find((d) => d.date === '2026-07-04')!).toMatchObject({ shift: DAY_SHIFT, restDay: true });
  });

  it('marks days after the end date as not employed and keeps the end date itself', () => {
    const days = byDate(buildEmployeeDays(input({ endDate: '2026-06-10' })));
    expect(days.get('2026-06-10')!.employed).toBe(true);
    expect(days.get('2026-06-11')!.employed).toBe(false);
    expect(days.get('2026-06-15')!.employed).toBe(false);
  });

  it('treats the hire date as employed when it is the first day of the period', () => {
    const days = buildEmployeeDays(input({ hireDate: '2026-06-01' }));
    expect(days.every((d) => d.employed)).toBe(true);
  });

  it('sets holidays by date, including one on a rest day', () => {
    const holidays = new Map<string, HolidayType>([
      ['2026-06-12', 'regular'],
      ['2026-06-06', 'special'],
      ['2026-05-31', 'regular'], // outside the period: ignored
    ]);
    const days = byDate(buildEmployeeDays(input({ holidays })));
    expect(days.get('2026-06-12')!.holiday).toBe('regular');
    expect(days.get('2026-06-06')).toMatchObject({ holiday: 'special', restDay: true });
    expect([...days.values()].filter((d) => d.holiday !== null)).toHaveLength(2);
  });

  it('separates paid and unpaid leave and prefers paid where they overlap', () => {
    const days = byDate(
      buildEmployeeDays(
        input({
          leaves: [
            { startDate: '2026-06-02', endDate: '2026-06-03', isPaid: true },
            { startDate: '2026-06-03', endDate: '2026-06-04', isPaid: false },
            { startDate: '2026-05-28', endDate: '2026-06-01', isPaid: false }, // starts before the period
          ],
        }),
      ),
    );
    expect(days.get('2026-06-01')!.leave).toBe('unpaid');
    expect(days.get('2026-06-02')!.leave).toBe('paid');
    expect(days.get('2026-06-03')!.leave).toBe('paid');
    expect(days.get('2026-06-04')!.leave).toBe('unpaid');
    expect(days.get('2026-06-05')!.leave).toBeNull();
  });

  it('prefers the later-starting assignment when two cover the same day', () => {
    const days = byDate(
      buildEmployeeDays(
        input({ assignments: [weekdayShift(), weekdayShift({ effectiveFrom: '2026-06-08', shift: NIGHT_SHIFT })] }),
      ),
    );
    expect(days.get('2026-06-05')!.shift).toEqual(DAY_SHIFT);
    expect(days.get('2026-06-08')!.shift).toEqual(NIGHT_SHIFT);
  });

  it('crosses a month boundary', () => {
    const days = buildEmployeeDays(input({ periodStart: '2026-06-16', periodEnd: '2026-07-01' }));
    expect(days).toHaveLength(16);
    expect(days.at(-1)!.date).toBe('2026-07-01');
  });

  it('fails closed on an employed day that no assignment covers, instead of borrowing a neighbour', () => {
    // Day shift to 7 June, night shift from 9 June, still employed on 8 June.
    const build = () =>
      buildEmployeeDays(
        input({
          assignments: [
            weekdayShift({ effectiveTo: '2026-06-07' }),
            weekdayShift({ effectiveFrom: '2026-06-09', shift: NIGHT_SHIFT }),
          ],
        }),
      );
    expect(build).toThrow(UncoveredShiftDatesError);
    expect(build).toThrow(/no shift assignment/);
    try {
      build();
    } catch (error) {
      expect((error as UncoveredShiftDatesError).dates).toEqual(['2026-06-08']);
    }
  });

  it('reports every uncovered employed day, before and after the assignments', () => {
    let caught: unknown;
    try {
      buildEmployeeDays(input({ assignments: [weekdayShift({ effectiveFrom: '2026-06-03', effectiveTo: '2026-06-13' })] }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(UncoveredShiftDatesError);
    expect((caught as UncoveredShiftDatesError).dates).toEqual(['2026-06-01', '2026-06-02', '2026-06-14', '2026-06-15']);
  });

  it('fails when the employee has no assignment at all, listing the employed days', () => {
    let caught: unknown;
    try {
      buildEmployeeDays(input({ endDate: '2026-06-03', assignments: [] }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(UncoveredShiftDatesError);
    expect((caught as Error).message).toMatch(/no shift assignment/);
    expect((caught as UncoveredShiftDatesError).dates).toEqual(['2026-06-01', '2026-06-02', '2026-06-03']);
  });

  it('fails with no dates when there is no assignment and no employed day to borrow from', () => {
    let caught: unknown;
    try {
      buildEmployeeDays(input({ hireDate: '2026-07-01', assignments: [] }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(UncoveredShiftDatesError);
    expect((caught as UncoveredShiftDatesError).dates).toEqual([]);
  });
});
