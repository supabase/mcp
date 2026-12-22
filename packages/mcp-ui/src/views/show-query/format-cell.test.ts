import { describe, expect, it } from 'vitest';
import { columnsOf, formatCell, formatDuration } from './format-cell';

describe('formatCell', () => {
  it('shows null and undefined as NULL', () => {
    expect(formatCell(null)).toEqual({ text: 'NULL', kind: 'null' });
    expect(formatCell(undefined)).toEqual({ text: 'NULL', kind: 'null' });
  });

  it('writes json and arrays as JSON, not "[object Object]"', () => {
    expect(formatCell({ a: [1, 2] }).text).toBe('{"a":[1,2]}');
    expect(formatCell([1, 'x']).text).toBe('[1,"x"]');
  });

  it('keeps an empty string distinct from NULL', () => {
    expect(formatCell('')).toEqual({ text: '', kind: 'text' });
  });

  it('marks numbers, so the grid can align them', () => {
    expect(formatCell(42).kind).toBe('number');
  });
});

describe('columnsOf', () => {
  it('lists every column in order of first appearance', () => {
    expect(
      columnsOf([
        { a: 1, b: 2 },
        { b: 3, c: 4 },
      ])
    ).toEqual(['a', 'b', 'c']);
  });
});

describe('formatDuration', () => {
  it('switches to seconds from one second', () => {
    expect(formatDuration(12)).toBe('12 ms');
    expect(formatDuration(1200)).toBe('1.2 s');
  });
});
