import { describe, expect, it } from 'vitest';
import {
  add,
  compare,
  div,
  formatPesos,
  mul,
  parseDecimal,
  pesosToCentavos,
  rational,
  roundHalfUp,
  sub,
  toPesos,
} from '../src/payroll/money.js';

describe('rational', () => {
  it('reduces to lowest terms with a positive denominator', () => {
    expect(rational(6n, 4n)).toEqual({ num: 3n, den: 2n });
    expect(rational(3n, -6n)).toEqual({ num: -1n, den: 2n });
    expect(rational(0n, -5n)).toEqual({ num: 0n, den: 1n });
  });

  it('rejects a zero denominator', () => {
    expect(() => rational(1n, 0n)).toThrow();
  });

  it('adds, subtracts, multiplies and divides exactly', () => {
    const third = rational(1n, 3n);
    const sixth = rational(1n, 6n);
    expect(add(third, sixth)).toEqual({ num: 1n, den: 2n });
    expect(sub(sixth, third)).toEqual({ num: -1n, den: 6n });
    expect(mul(third, rational(3n, 7n))).toEqual({ num: 1n, den: 7n });
    expect(div(third, sixth)).toEqual({ num: 2n, den: 1n });
    expect(() => div(third, rational(0n))).toThrow();
  });

  it('compares values', () => {
    expect(compare(rational(1n, 3n), rational(2n, 6n))).toBe(0);
    expect(compare(rational(1n, 3n), rational(1n, 2n))).toBe(-1);
    expect(compare(rational(-1n, 2n), rational(-2n, 3n))).toBe(1);
  });
});

describe('parseDecimal', () => {
  it('parses decimal strings exactly', () => {
    expect(parseDecimal('1.69')).toEqual({ num: 169n, den: 100n });
    expect(parseDecimal('24000.00')).toEqual({ num: 24000n, den: 1n });
    expect(parseDecimal('0.025')).toEqual({ num: 1n, den: 40n });
    expect(parseDecimal('-4270.70')).toEqual({ num: -42707n, den: 10n });
    expect(parseDecimal('+0.5')).toEqual({ num: 1n, den: 2n });
  });

  it('parses JSON numbers through their shortest decimal form, not their binary value', () => {
    expect(parseDecimal(0.1)).toEqual({ num: 1n, den: 10n });
    expect(parseDecimal(2.6)).toEqual({ num: 13n, den: 5n });
    expect(parseDecimal(937.5)).toEqual({ num: 1875n, den: 2n });
    expect(parseDecimal(333333)).toEqual({ num: 333333n, den: 1n });
    expect(parseDecimal(1e-7)).toEqual({ num: 1n, den: 10000000n });
    expect(parseDecimal('1.5e3')).toEqual({ num: 1500n, den: 1n });
  });

  it.each(['', ' 1', '1 ', 'abc', '1.2.3', '1,000', '.5', '5.', '0x10', 'NaN', 'Infinity', '1e', '--1'])(
    'rejects %j',
    (value) => {
      expect(() => parseDecimal(value)).toThrow();
    },
  );

  it.each([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])('rejects the number %s', (value) => {
    expect(() => parseDecimal(value)).toThrow();
  });
});

describe('pesosToCentavos', () => {
  it('converts whole-centavo amounts exactly', () => {
    expect(pesosToCentavos('24000.00')).toBe(2400000n);
    expect(pesosToCentavos('937.5')).toBe(93750n);
    expect(pesosToCentavos(4270.7)).toBe(427070n);
    expect(pesosToCentavos(0.29)).toBe(29n);
    expect(pesosToCentavos('-1.01')).toBe(-101n);
    expect(pesosToCentavos(0)).toBe(0n);
  });

  it('rejects fractions of a centavo and garbage', () => {
    expect(() => pesosToCentavos('1.005')).toThrow();
    expect(() => pesosToCentavos(0.001)).toThrow();
    expect(() => pesosToCentavos('12,000')).toThrow();
  });
});

describe('roundHalfUp', () => {
  it('rounds to the nearest integer', () => {
    expect(roundHalfUp(rational(149n, 100n))).toBe(1n);
    expect(roundHalfUp(rational(151n, 100n))).toBe(2n);
    expect(roundHalfUp(rational(7n))).toBe(7n);
    expect(roundHalfUp(rational(0n))).toBe(0n);
  });

  it('rounds exact halves up', () => {
    expect(roundHalfUp(rational(1n, 2n))).toBe(1n);
    expect(roundHalfUp(rational(5n, 2n))).toBe(3n);
    // 1.005 pesos = 100.5 centavos. A float `Math.round(1.005 * 100)` gives 100.
    expect(roundHalfUp(mul(parseDecimal('1.005'), rational(100n)))).toBe(101n);
  });

  it('rounds negative values symmetrically, with halves away from zero', () => {
    expect(roundHalfUp(rational(-1n, 2n))).toBe(-1n);
    expect(roundHalfUp(rational(-5n, 2n))).toBe(-3n);
    expect(roundHalfUp(rational(-149n, 100n))).toBe(-1n);
    expect(roundHalfUp(rational(-151n, 100n))).toBe(-2n);
  });

  it('rounds the docs example of 10 late minutes to 22.99 pesos', () => {
    // 10 × 2,400,000 centavos × 12 ÷ 261 ÷ 480 = 2298.85… centavos
    expect(roundHalfUp(rational(10n * 2400000n * 12n, 261n * 480n))).toBe(2299n);
  });
});

describe('toPesos and formatPesos', () => {
  it('converts centavos to a two-decimal peso number', () => {
    expect(toPesos(1214942n)).toBe(12149.42);
    expect(toPesos(-2299n)).toBe(-22.99);
    expect(toPesos(0n)).toBe(0);
    expect(toPesos(5n)).toBe(0.05);
  });

  it('rejects amounts beyond the safe integer range', () => {
    expect(() => toPesos(BigInt(Number.MAX_SAFE_INTEGER) + 1n)).toThrow();
  });

  it('formats centavos as an exact peso string', () => {
    expect(formatPesos(1214942n)).toBe('12149.42');
    expect(formatPesos(5n)).toBe('0.05');
    expect(formatPesos(-2299n)).toBe('-22.99');
    expect(formatPesos(-5n)).toBe('-0.05');
    expect(formatPesos(0n)).toBe('0.00');
  });
});
