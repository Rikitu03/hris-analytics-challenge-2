/**
 * Exact money arithmetic for payroll.
 *
 * Amounts are integer centavos (`bigint`). Intermediate values are exact
 * rationals, so a pay line is rounded only once, with `roundHalfUp`.
 */
import type { Rational } from './types.js';

export type { Rational } from './types.js';

function gcd(a: bigint, b: bigint): bigint {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) [x, y] = [y, x % y];
  return x;
}

/** Builds `num / den` in lowest terms with a positive denominator. */
export function rational(num: bigint, den: bigint = 1n): Rational {
  if (den === 0n) throw new RangeError('Rational denominator must not be zero');
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  const g = gcd(num, den);
  return g > 1n ? { num: num / g, den: den / g } : { num, den };
}

export const ZERO: Rational = { num: 0n, den: 1n };
export const ONE: Rational = { num: 1n, den: 1n };

export function add(a: Rational, b: Rational): Rational {
  return rational(a.num * b.den + b.num * a.den, a.den * b.den);
}

export function sub(a: Rational, b: Rational): Rational {
  return rational(a.num * b.den - b.num * a.den, a.den * b.den);
}

export function mul(a: Rational, b: Rational): Rational {
  return rational(a.num * b.num, a.den * b.den);
}

export function div(a: Rational, b: Rational): Rational {
  if (b.num === 0n) throw new RangeError('Division by zero');
  return rational(a.num * b.den, a.den * b.num);
}

/** Returns -1, 0 or 1. */
export function compare(a: Rational, b: Rational): -1 | 0 | 1 {
  const diff = a.num * b.den - b.num * a.den;
  return diff < 0n ? -1 : diff > 0n ? 1 : 0;
}

const DECIMAL = /^([+-]?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/;
const MAX_EXPONENT = 400;

/**
 * Parses a decimal string, or a JSON number through its shortest decimal
 * form, into an exact rational. `"1.69"` gives 169/100 and `0.1` gives 1/10.
 * Throws on anything that is not a finite decimal.
 */
export function parseDecimal(value: string | number): Rational {
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new TypeError(`Not a finite number: ${value}`);
  }
  const text = typeof value === 'number' ? String(value) : value;
  const match = typeof text === 'string' ? DECIMAL.exec(text) : null;
  if (!match) throw new TypeError(`Not a decimal number: ${JSON.stringify(value)}`);
  const [, sign, whole, fraction = '', exponentText = '0'] = match;
  const exponent = Number(exponentText) - fraction.length;
  if (Math.abs(exponent) > MAX_EXPONENT) throw new RangeError(`Exponent out of range: ${JSON.stringify(value)}`);
  let num = BigInt(`${whole}${fraction}`);
  if (sign === '-') num = -num;
  return exponent >= 0 ? rational(num * 10n ** BigInt(exponent)) : rational(num, 10n ** BigInt(-exponent));
}

/** Converts pesos to exact integer centavos. Throws unless the amount is whole centavos. */
export function pesosToCentavos(value: string | number): bigint {
  const centavos = mul(parseDecimal(value), rational(100n));
  if (centavos.den !== 1n) throw new RangeError(`Not a whole number of centavos: ${JSON.stringify(value)}`);
  return centavos.num;
}

/**
 * Rounds to the nearest integer. Exact halves round away from zero, so 2.5
 * gives 3 and -2.5 gives -3. Negative values round symmetrically to positives.
 */
export function roundHalfUp(r: Rational): bigint {
  const negative = r.num < 0n;
  const abs = negative ? -r.num : r.num;
  const rounded = (2n * abs + r.den) / (2n * r.den);
  return negative ? -rounded : rounded;
}

/** Converts integer centavos to a peso number with two decimals, for the HTTP boundary. */
export function toPesos(centavos: bigint): number {
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  if (centavos > max || centavos < -max) throw new RangeError(`Amount out of safe range: ${centavos}`);
  return Number(centavos) / 100;
}

/** Formats integer centavos as an exact peso string, e.g. `12149.42`. */
export function formatPesos(centavos: bigint): string {
  const negative = centavos < 0n;
  const abs = negative ? -centavos : centavos;
  const text = `${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`;
  return negative ? `-${text}` : text;
}
