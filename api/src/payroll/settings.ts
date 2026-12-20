import { compare, parseDecimal, pesosToCentavos, ZERO } from './money.js';
import type { PayrollSettings, Rational, TaxBracket } from './types.js';

/** The `payroll_settings` keys the calculator needs. Every one must be present. */
export const SETTING_KEYS = [
  'workdays_per_year',
  'sss',
  'philhealth',
  'pagibig',
  'withholding_tax_semi_monthly',
  'overtime_multipliers',
  'night_premium',
  'holiday_premium',
] as const;

type Path = string;

class SettingsError extends Error {
  constructor(path: Path, problem: string) {
    super(`Invalid payroll setting ${path}: ${problem}`);
    this.name = 'SettingsError';
  }
}

function object(value: unknown, path: Path): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SettingsError(path, 'expected an object');
  }
  return value as Record<string, unknown>;
}

function decimalText(value: unknown, path: Path): string {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new SettingsError(path, 'expected a finite number');
    return String(value);
  }
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  throw new SettingsError(path, `expected a number, got ${JSON.stringify(value) ?? String(value)}`);
}

/** A non-negative exact rate such as 0.05 or 1.69. */
function rate(value: unknown, path: Path): Rational {
  let parsed: Rational;
  try {
    parsed = parseDecimal(decimalText(value, path));
  } catch (error) {
    if (error instanceof SettingsError) throw error;
    throw new SettingsError(path, `not a decimal number (${JSON.stringify(value)})`);
  }
  if (compare(parsed, ZERO) < 0) throw new SettingsError(path, 'must not be negative');
  return parsed;
}

/** A non-negative peso amount, as whole centavos. */
function centavos(value: unknown, path: Path): bigint {
  let parsed: bigint;
  try {
    parsed = pesosToCentavos(decimalText(value, path));
  } catch (error) {
    if (error instanceof SettingsError) throw error;
    throw new SettingsError(path, `not a whole number of centavos (${JSON.stringify(value)})`);
  }
  if (parsed < 0n) throw new SettingsError(path, 'must not be negative');
  return parsed;
}

function positiveInteger(value: unknown, path: Path): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    throw new SettingsError(path, `expected a positive integer, got ${JSON.stringify(value) ?? String(value)}`);
  }
  return value;
}

function clockTime(value: unknown, path: Path): string {
  if (typeof value !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) {
    throw new SettingsError(path, `expected HH:MM, got ${JSON.stringify(value) ?? String(value)}`);
  }
  return value;
}

function taxTable(value: unknown, path: Path): TaxBracket[] {
  if (!Array.isArray(value) || value.length === 0) throw new SettingsError(path, 'expected a non-empty array of brackets');
  const brackets = value.map((row, index) => {
    const bracket = object(row, `${path}[${index}]`);
    return {
      overCentavos: centavos(bracket.over, `${path}[${index}].over`),
      baseTaxCentavos: centavos(bracket.base_tax, `${path}[${index}].base_tax`),
      rate: rate(bracket.rate, `${path}[${index}].rate`),
    };
  });
  if (brackets[0]!.overCentavos !== 0n) throw new SettingsError(`${path}[0].over`, 'the first bracket must start at 0');
  for (let i = 1; i < brackets.length; i++) {
    if (brackets[i]!.overCentavos <= brackets[i - 1]!.overCentavos) {
      throw new SettingsError(`${path}[${i}].over`, 'brackets must be in strictly ascending order');
    }
  }
  return brackets;
}

/**
 * Parses and validates the `payroll_settings` rows. Fails closed: a missing,
 * duplicated or malformed key throws, so no pay is ever worked out from a
 * partial or guessed configuration. Unknown extra keys are ignored.
 */
export function parsePayrollSettings(rows: { key: string; value: unknown }[]): PayrollSettings {
  const values = new Map<string, unknown>();
  for (const row of rows) {
    if (values.has(row.key)) throw new Error(`Invalid payroll settings: duplicate key ${row.key}`);
    values.set(row.key, row.value);
  }
  const missing = SETTING_KEYS.filter((key) => !values.has(key));
  if (missing.length > 0) throw new Error(`Invalid payroll settings: missing ${missing.join(', ')}`);

  const workdays = object(values.get('workdays_per_year'), 'workdays_per_year');
  const sss = object(values.get('sss'), 'sss');
  const philhealth = object(values.get('philhealth'), 'philhealth');
  const pagibig = object(values.get('pagibig'), 'pagibig');
  const overtime = object(values.get('overtime_multipliers'), 'overtime_multipliers');
  const night = object(values.get('night_premium'), 'night_premium');
  const holiday = object(values.get('holiday_premium'), 'holiday_premium');

  const floor = centavos(philhealth.monthly_salary_floor, 'philhealth.monthly_salary_floor');
  const ceiling = centavos(philhealth.monthly_salary_ceiling, 'philhealth.monthly_salary_ceiling');
  if (ceiling < floor) throw new SettingsError('philhealth.monthly_salary_ceiling', 'must not be below the floor');

  return {
    workdaysPerYear: positiveInteger(workdays.days, 'workdays_per_year.days'),
    paidHoursPerDay: positiveInteger(workdays.paid_hours_per_day, 'workdays_per_year.paid_hours_per_day'),
    sss: {
      rate: rate(sss.rate, 'sss.rate'),
      monthlySalaryCapCentavos: centavos(sss.monthly_salary_cap, 'sss.monthly_salary_cap'),
    },
    philhealth: {
      rate: rate(philhealth.rate, 'philhealth.rate'),
      monthlySalaryFloorCentavos: floor,
      monthlySalaryCeilingCentavos: ceiling,
    },
    pagibigPerPeriodCentavos: centavos(pagibig.amount_per_period, 'pagibig.amount_per_period'),
    withholdingTax: taxTable(values.get('withholding_tax_semi_monthly'), 'withholding_tax_semi_monthly'),
    overtimeMultipliers: {
      regularDay: rate(overtime.regular_day, 'overtime_multipliers.regular_day'),
      restDayOrSpecialDay: rate(overtime.rest_day_or_special_day, 'overtime_multipliers.rest_day_or_special_day'),
      regularHoliday: rate(overtime.regular_holiday, 'overtime_multipliers.regular_holiday'),
    },
    nightPremium: {
      rate: rate(night.rate, 'night_premium.rate'),
      from: clockTime(night.from, 'night_premium.from'),
      to: clockTime(night.to, 'night_premium.to'),
    },
    holidayPremium: {
      regularHoliday: rate(holiday.regular_holiday, 'holiday_premium.regular_holiday'),
      specialDay: rate(holiday.special_day, 'holiday_premium.special_day'),
    },
  };
}

const r = (num: bigint, den: bigint): Rational => ({ num, den });

/** The documented settings (docs/payroll-rules.md), for unit tests. Fractions are in lowest terms. */
export const DEFAULT_SETTINGS: PayrollSettings = {
  workdaysPerYear: 261,
  paidHoursPerDay: 8,
  sss: { rate: r(1n, 20n), monthlySalaryCapCentavos: 3_500_000n },
  philhealth: { rate: r(1n, 40n), monthlySalaryFloorCentavos: 1_000_000n, monthlySalaryCeilingCentavos: 10_000_000n },
  pagibigPerPeriodCentavos: 10_000n,
  withholdingTax: [
    { overCentavos: 0n, baseTaxCentavos: 0n, rate: r(0n, 1n) },
    { overCentavos: 1_041_700n, baseTaxCentavos: 0n, rate: r(3n, 20n) },
    { overCentavos: 1_666_700n, baseTaxCentavos: 93_750n, rate: r(1n, 5n) },
    { overCentavos: 3_333_300n, baseTaxCentavos: 427_070n, rate: r(1n, 4n) },
    { overCentavos: 8_333_300n, baseTaxCentavos: 1_677_070n, rate: r(3n, 10n) },
    { overCentavos: 33_333_300n, baseTaxCentavos: 9_177_070n, rate: r(7n, 20n) },
  ],
  overtimeMultipliers: { regularDay: r(5n, 4n), restDayOrSpecialDay: r(169n, 100n), regularHoliday: r(13n, 5n) },
  nightPremium: { rate: r(1n, 10n), from: '22:00', to: '06:00' },
  holidayPremium: { regularHoliday: r(1n, 1n), specialDay: r(3n, 10n) },
};
