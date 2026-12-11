import { describe, expect, it } from 'vitest';
import { numericColumnsOf, resolveAxes } from './chart-columns';

const rows = [
  { month: 'jan', total: '120.50', count: 3, note: null, flag: true },
  { month: 'feb', total: '98', count: 5, note: null, flag: false },
];

describe('numericColumnsOf', () => {
  it('takes numbers and numeric text, but not text, booleans or all-null columns', () => {
    expect(numericColumnsOf(rows)).toEqual(['total', 'count']);
  });

  it('ignores nulls in a column, and rejects one mixed with text', () => {
    expect(numericColumnsOf([{ a: 1 }, { a: null }, { a: 3 }])).toEqual(['a']);
    expect(numericColumnsOf([{ a: 1 }, { a: 'n/a' }])).toEqual([]);
  });
});

describe('resolveAxes', () => {
  it('defaults to the first numeric column against the first text one', () => {
    expect(resolveAxes(rows, {})).toMatchObject({ x: 'month', y: 'total' });
  });

  it('keeps picks that are still in the rows', () => {
    expect(resolveAxes(rows, { x: 'flag', y: 'count' })).toMatchObject({
      x: 'flag',
      y: 'count',
    });
  });

  it('falls back when a pick is gone, or a Y pick is not numeric', () => {
    expect(resolveAxes(rows, { x: 'gone', y: 'month' })).toMatchObject({
      x: 'month',
      y: 'total',
    });
  });

  it('has no Y when nothing is numeric, and X is still a column', () => {
    expect(resolveAxes([{ a: 'x', b: 'y' }], {})).toMatchObject({
      x: 'a',
      y: undefined,
    });
  });

  it('puts X on another column than Y when every column is numeric', () => {
    expect(resolveAxes([{ a: 1, b: 2 }], {})).toMatchObject({ x: 'b', y: 'a' });
  });
});
