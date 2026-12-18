import { describe, expect, it } from 'vitest';
import {
  chartPoints,
  formatTicks,
  lineRuns,
  MAX_CHART_POINTS,
  niceScale,
} from './chart-layout';

describe('chartPoints', () => {
  it('labels by X and values by Y, reading numeric text as numbers', () => {
    const { points } = chartPoints(
      [
        { m: 'jan', n: '12.5' },
        { m: 'feb', n: 3 },
      ],
      'm',
      'n'
    );
    expect(points).toEqual([
      { label: 'jan', value: 12.5 },
      { label: 'feb', value: 3 },
    ]);
  });

  it('keeps a row with no number as an empty slot', () => {
    const { points } = chartPoints(
      [{ m: 'a', n: null }, { m: 'b', n: 2 }, { m: 'c' }],
      'm',
      'n'
    );
    expect(points).toEqual([
      { label: 'a', value: null },
      { label: 'b', value: 2 },
      { label: 'c', value: null },
    ]);
  });

  it('keeps the first rows past the cap and reports the total', () => {
    const rows = Array.from({ length: MAX_CHART_POINTS + 5 }, (_, i) => ({
      m: i,
      n: i,
    }));
    const result = chartPoints(rows, 'm', 'n');
    expect(result.points).toHaveLength(MAX_CHART_POINTS);
    expect(result.total).toBe(MAX_CHART_POINTS + 5);
  });
});

describe('chartPoints with dates', () => {
  it('draws dates oldest first, whatever order the rows came in', () => {
    const { points } = chartPoints(
      [
        { day: '2026-01-03', n: 3 },
        { day: '2026-01-01', n: 1 },
        { day: null, n: 9 },
        { day: '2026-01-02', n: 2 },
      ],
      'day',
      'n'
    );
    expect(points.map((point) => point.value)).toEqual([1, 2, 3, 9]);
  });

  it('keeps the query order for categories', () => {
    const { points } = chartPoints(
      [
        { plan: 'pro', n: 2 },
        { plan: 'free', n: 1 },
      ],
      'plan',
      'n'
    );
    expect(points.map((point) => point.label)).toEqual(['pro', 'free']);
  });
});

describe('niceScale', () => {
  it('starts at zero with round ticks', () => {
    expect(niceScale([3, 87])).toEqual({
      min: 0,
      max: 100,
      ticks: [0, 50, 100],
    });
  });

  it('spans negatives and zero', () => {
    const { min, max, ticks } = niceScale([-30, 70])!;
    expect(min).toBeLessThanOrEqual(-30);
    expect(max).toBeGreaterThanOrEqual(70);
    expect(ticks).toContain(0);
  });

  it('gives up, rather than hang, when the values overflow the axis', () => {
    expect(niceScale([1.7e308])).toBeUndefined();
    expect(niceScale([-1.7e308, 1.7e308])).toBeUndefined();
  });

  it('keeps float steps clean and handles all zeros', () => {
    expect(niceScale([0.1, 0.3])?.ticks).toEqual([0, 0.1, 0.2, 0.3]);
    expect(niceScale([0, 0])?.max).toBeGreaterThan(0);
  });
});

describe('lineRuns', () => {
  it('breaks the line at a row with no number', () => {
    const point = (value: number | null) => ({ label: '', value });
    expect(lineRuns([point(1), point(2), point(null), point(4)])).toEqual([
      [
        { index: 0, value: 1 },
        { index: 1, value: 2 },
      ],
      [{ index: 3, value: 4 }],
    ]);
  });
});

describe('formatTicks', () => {
  it('keeps the labels of small values apart', () => {
    const scale = niceScale([0.01, 0.04])!;
    const labels = formatTicks(scale.ticks);

    expect(new Set(labels).size).toBe(labels.length);
    expect(labels).toContain('0.04');
  });

  it('shortens large values', () => {
    expect(formatTicks([0, 1500, 3000])).toEqual(['0', '1.5K', '3K']);
  });
});
