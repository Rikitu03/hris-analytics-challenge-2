import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GoalBreakdownSection } from '../app/(app)/goals/goal-breakdown-section';
import { goalActualValue, goalStatus, goalTarget, goalValue, type GoalMetricCode, type GoalResult } from '../lib/goals';

function result(metric: GoalMetricCode, actual: number | null, target: number, status: GoalResult['status'] = 'on_track'): GoalResult {
  return { metric, actual, target, status };
}

describe('Goals Actual display modes', () => {
  it.each([
    ['late_days', 10 / 9, 2, '1d', '1.11 days'],
    ['avg_reply_time', 191.98267402637228, 300, '3m 12s', '191.98 sec'],
    ['active_hours', 6.340217113665389, 5, '6h 20m', '6.34 hrs / day'],
    ['restricted_messages', 272 / 9, 45, '30 messages', '30.22 messages'],
    ['restricted_app_minutes', 27.831481481481482, 120, '28m', '27.83 min'],
    ['approved_overtime_hours', 38 / 9, 12, '4h 13m', '4.22 hrs'],
  ] as const)('formats %s and restores its original value', (metric, value, target, readable, original) => {
    const goal = Object.freeze(result(metric, value, target));
    const before = { ...goal };
    expect(goalActualValue(goal)).toBe(readable);
    expect(goalActualValue(goal, true)).toBe(original);
    expect(goalActualValue(goal, true)).toBe(goalValue(goal));
    expect(goal).toEqual(before);
    expect(goalTarget(goal)).toContain(String(target));
    expect(goalStatus(goal)).toBe('on_track');
  });

  it.each([
    ['approved_overtime_hours', 25 + 1 / 60, 48, '1d 1h 1m'],
    ['active_hours', 6.5, 5, '6h 30m'],
    ['approved_overtime_hours', 4 + 13 / 60, 12, '4h 13m'],
    ['restricted_app_minutes', 59.6, 120, '1h'],
    ['approved_overtime_hours', 23 + 59.6 / 60, 30, '1d'],
    ['avg_reply_time', 3599.6, 5000, '1h'],
    ['avg_reply_time', 27.6, 300, '28s'],
    ['late_days', 3, 2, '3d'],
    ['restricted_messages', 1, 45, '1 message'],
  ] as const)('keeps natural units and carries rounded units for %s at %s', (metric, value, target, expected) => {
    expect(goalActualValue(result(metric, value, target))).toBe(expected);
  });

  it.each([
    ['active_hours', 6.999, 7, '< 7h'],
    ['approved_overtime_hours', 7.001, 7, '> 7h'],
    ['late_days', 2.4, 2, '> 2d'],
    ['restricted_messages', 45.1, 45, '> 45 messages'],
    ['avg_reply_time', 299.99, 300, '< 5m'],
    ['restricted_app_minutes', 120.1, 120, '> 2h'],
  ] as const)('does not create a false target tie for %s', (metric, value, target, expected) => {
    const goal = result(metric, value, target, 'behind');
    expect(goalActualValue(goal)).toBe(expected);
    expect(goalActualValue(goal, true)).toBe(goalValue(goal));
    expect(goalStatus(goal)).toBe('behind');
  });

  it('keeps genuine zero, missing data, invalid values and small nonzero values distinct', () => {
    for (const metric of ['avg_reply_time', 'active_hours', 'restricted_app_minutes', 'late_days', 'restricted_messages'] as const) {
      expect(goalActualValue(result(metric, null, 10, 'no_data'))).toBe('—');
      expect(goalActualValue(result(metric, Number.NaN, 10))).toBe('—');
      expect(goalActualValue(result(metric, Number.POSITIVE_INFINITY, 10))).toBe('—');
      expect(goalActualValue(result(metric, 0, 10))).toMatch(/^0/);
      expect(goalActualValue(result(metric, 0.001, 10))).toMatch(/^< 1/);
    }
    expect(goalActualValue(result('active_hours', -0.001, 5))).toBe('< 0m');
    expect(goalActualValue(result('active_hours', -1.5, 5))).toBe('-1h 30m');
    expect(goalActualValue(result('active_hours', Number.MAX_VALUE, 5))).toBe(goalValue(result('active_hours', Number.MAX_VALUE, 5)));
  });

  it('leaves percentages, original summaries, targets and API assessments unchanged', () => {
    const goal = result('attendance_rate', 174 / 161 * 100, 95);
    expect(goalActualValue(goal)).toBe('108.07%');
    expect(goalActualValue(goal, true)).toBe('108.07%');
    expect(goalTarget(goal)).toBe('≥ 95%');
    const hours = result('active_hours', 6.340217113665389, 5);
    expect(goalValue(hours)).toBe('6.34 hrs / day');
    expect(goalTarget(hours)).toBe('≥ 5 hrs / day');
    expect(goalStatus(hours)).toBe('on_track');
  });

  it('does not assert an inequality against a target that itself rounds to a different value', () => {
    expect(goalActualValue(result('late_days', 1.01, 1.1))).toBe('1.01 days');
    expect(goalActualValue(result('active_hours', 5.019, 5.02, 'behind'))).toBe('5.019 hrs / day');
  });

  it('renders labeled, initially-off Precise switches and readable actuals in personal, team and member tables', () => {
    const goals = [result('active_hours', 6.340217113665389, 5)];
    for (const options of [{}, { team: true }, { compact: true }]) {
      const html = renderToStaticMarkup(createElement(GoalBreakdownSection, { goals, title: 'Monthly goals', ...options }));
      expect(html).toContain('6h 20m');
      expect(html).toContain('Precise');
      expect(html).toContain('aria-label="Precise actual values"');
      expect(html).toContain('role="switch"');
      expect(html).not.toMatch(/<input[^>]*checked/);
      expect(html).toContain('≥ 5 hrs / day');
      expect(html).toContain('On track');
      expect(html).not.toContain('≈');
      expect(html).not.toContain('6h 20m/day');
    }
  });

  it.each(['empty', 'error', 'not-connected'] as const)('does not present a mode control on a %s state', state => {
    const html = renderToStaticMarkup(createElement(GoalBreakdownSection, { goals: [], title: 'Monthly goals', state }));
    expect(html).not.toContain('Precise actual values');
    expect(html).not.toContain('<table');
    if (state === 'error') expect(html).toContain('role="alert"');
  });
});
