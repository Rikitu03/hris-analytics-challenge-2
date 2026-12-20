import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, parsePayrollSettings, SETTING_KEYS } from '../src/payroll/settings.js';

/** The eight rows as they are stored in `payroll_settings` (JSON values). */
const dbRows = (): { key: string; value: unknown }[] => [
  { key: 'workdays_per_year', value: { days: 261, paid_hours_per_day: 8 } },
  { key: 'sss', value: { rate: 0.05, monthly_salary_cap: 35000 } },
  { key: 'philhealth', value: { rate: 0.025, monthly_salary_floor: 10000, monthly_salary_ceiling: 100000 } },
  { key: 'pagibig', value: { amount_per_period: 100 } },
  {
    key: 'withholding_tax_semi_monthly',
    value: [
      { over: 0, base_tax: 0, rate: 0 },
      { over: 10417, base_tax: 0, rate: 0.15 },
      { over: 16667, base_tax: 937.5, rate: 0.2 },
      { over: 33333, base_tax: 4270.7, rate: 0.25 },
      { over: 83333, base_tax: 16770.7, rate: 0.3 },
      { over: 333333, base_tax: 91770.7, rate: 0.35 },
    ],
  },
  { key: 'overtime_multipliers', value: { regular_day: 1.25, rest_day_or_special_day: 1.69, regular_holiday: 2.6 } },
  { key: 'night_premium', value: { rate: 0.1, from: '22:00', to: '06:00' } },
  { key: 'holiday_premium', value: { regular_holiday: 1, special_day: 0.3 } },
];

/** Replaces one key's value. */
const withValue = (key: string, value: unknown) => dbRows().map((row) => (row.key === key ? { key, value } : row));

describe('parsePayrollSettings', () => {
  it('parses the stored rows into exactly the documented settings', () => {
    expect(parsePayrollSettings(dbRows())).toEqual(DEFAULT_SETTINGS);
  });

  it('parses JSON numbers as exact fractions, not floats', () => {
    const settings = parsePayrollSettings(dbRows());
    expect(settings.nightPremium.rate).toEqual({ num: 1n, den: 10n });
    expect(settings.overtimeMultipliers.restDayOrSpecialDay).toEqual({ num: 169n, den: 100n });
    expect(settings.philhealth.rate).toEqual({ num: 1n, den: 40n });
    expect(settings.withholdingTax[3]).toEqual({ overCentavos: 3_333_300n, baseTaxCentavos: 427_070n, rate: { num: 1n, den: 4n } });
  });

  it('accepts decimal strings and ignores unknown extra keys', () => {
    const rows = withValue('sss', { rate: '0.05', monthly_salary_cap: '35000.00' });
    rows.push({ key: 'future_setting', value: { anything: true } });
    expect(parsePayrollSettings(rows)).toEqual(DEFAULT_SETTINGS);
  });

  it('does not depend on row order', () => {
    expect(parsePayrollSettings(dbRows().reverse())).toEqual(DEFAULT_SETTINGS);
  });

  it.each(SETTING_KEYS)('fails closed when %s is missing', (key) => {
    const rows = dbRows().filter((row) => row.key !== key);
    expect(() => parsePayrollSettings(rows)).toThrow(new RegExp(`missing ${key}`));
  });

  it('names every missing key', () => {
    expect(() => parsePayrollSettings([])).toThrow(`missing ${SETTING_KEYS.join(', ')}`);
  });

  it('rejects a duplicated key', () => {
    expect(() => parsePayrollSettings([...dbRows(), { key: 'sss', value: { rate: 0.05, monthly_salary_cap: 35000 } }])).toThrow(
      /duplicate key sss/,
    );
  });

  it.each([
    ['a value that is not an object', 'pagibig', 100, /pagibig: expected an object/],
    ['a null value', 'holiday_premium', null, /holiday_premium: expected an object/],
    ['a missing field', 'sss', { rate: 0.05 }, /sss\.monthly_salary_cap: expected a number/],
    ['a non-numeric rate', 'sss', { rate: 'five percent', monthly_salary_cap: 35000 }, /sss\.rate: not a decimal/],
    ['a boolean amount', 'pagibig', { amount_per_period: true }, /pagibig\.amount_per_period: expected a number/],
    ['a negative rate', 'night_premium', { rate: -0.1, from: '22:00', to: '06:00' }, /night_premium\.rate: must not be negative/],
    ['a negative amount', 'pagibig', { amount_per_period: -100 }, /must not be negative/],
    ['a fraction of a centavo', 'pagibig', { amount_per_period: 100.005 }, /whole number of centavos/],
    ['zero workdays', 'workdays_per_year', { days: 0, paid_hours_per_day: 8 }, /workdays_per_year\.days: expected a positive integer/],
    ['fractional hours', 'workdays_per_year', { days: 261, paid_hours_per_day: 7.5 }, /paid_hours_per_day: expected a positive integer/],
    ['a bad time', 'night_premium', { rate: 0.1, from: '10 PM', to: '06:00' }, /night_premium\.from: expected HH:MM/],
    ['an out-of-range time', 'night_premium', { rate: 0.1, from: '22:00', to: '24:00' }, /night_premium\.to: expected HH:MM/],
    [
      'a ceiling below the floor',
      'philhealth',
      { rate: 0.025, monthly_salary_floor: 100000, monthly_salary_ceiling: 10000 },
      /ceiling: must not be below the floor/,
    ],
    ['an empty tax table', 'withholding_tax_semi_monthly', [], /expected a non-empty array/],
    ['a tax table object', 'withholding_tax_semi_monthly', { over: 0 }, /expected a non-empty array/],
    [
      'a tax table not starting at 0',
      'withholding_tax_semi_monthly',
      [{ over: 10417, base_tax: 0, rate: 0.15 }],
      /\[0\]\.over: the first bracket must start at 0/,
    ],
    [
      'an unsorted tax table',
      'withholding_tax_semi_monthly',
      [
        { over: 0, base_tax: 0, rate: 0 },
        { over: 16667, base_tax: 937.5, rate: 0.2 },
        { over: 10417, base_tax: 0, rate: 0.15 },
      ],
      /\[2\]\.over: brackets must be in strictly ascending order/,
    ],
    ['a bracket missing its rate', 'withholding_tax_semi_monthly', [{ over: 0, base_tax: 0 }], /\[0\]\.rate: expected a number/],
  ])('fails closed on %s', (_label, key, value, message) => {
    expect(() => parsePayrollSettings(withValue(key, value))).toThrow(message);
  });

  it('throws a plain Error whose message names the setting', () => {
    let caught: unknown;
    try {
      parsePayrollSettings(withValue('sss', { rate: 0.05 }));
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toBe('Invalid payroll setting sss.monthly_salary_cap: expected a number, got undefined');
  });
});
