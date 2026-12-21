import { describe, expect, it } from 'vitest';
import {
  chartPoints,
  formatTicks,
  hitAreas,
  labelsThatFit,
  tickPlacement,
  lineRuns,
  niceScale,
  xPositions,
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
});

describe('chartPoints with dates', () => {
  it('draws dates oldest first, whatever order the rows came in', () => {
    const { points } = chartPoints(
      [
        { day: '2026-01-03', n: 3 },
        { day: '2026-01-01', n: 1 },
        { day: '2026-01-02', n: 2 },
      ],
      'day',
      'n'
    );
    expect(points.map((point) => point.value)).toEqual([1, 2, 3]);
  });

  it('leaves a row with no date off the chart, and counts it', () => {
    // The 500 came first, but when is unknown: drawn last, it would look like
    // a jump after the newest date.
    const result = chartPoints(
      [
        { day: null, n: 500 },
        { day: '2026-01-01', n: 10 },
        { day: '2026-02-01', n: 20 },
      ],
      'day',
      'n'
    );
    expect(result.points.map((point) => point.value)).toEqual([10, 20]);
    expect(result.omitted).toBe(1);
  });

  it('keeps the query order when a date column has a non-date past the first 50 rows', () => {
    // Descending dates, then a row that makes the column not all dates.
    const rows = [
      ...Array.from({ length: 50 }, (_, i) => ({
        day: `2026-02-${String(28 - (i % 28)).padStart(2, '0')}`,
        n: i,
      })),
      { day: 'Other', n: 50 },
    ];
    const { points } = chartPoints(rows, 'day', 'n');
    expect(points).toHaveLength(51);
    expect(points.map((point) => point.value)).toEqual(
      rows.map((row) => row.n)
    );
    expect(points.every((point) => point.time === undefined)).toBe(true);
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

describe('chartPoints by time', () => {
  it('carries each date', () => {
    const dated = chartPoints(
      [
        { day: '2026-01-02', n: 2 },
        { day: '2026-01-01', n: 1 },
      ],
      'day',
      'n'
    );
    expect(dated.points.map((point) => point.time)).toEqual([
      Date.parse('2026-01-01'),
      Date.parse('2026-01-02'),
    ]);
  });
});

describe('date ticks', () => {
  const ticksOf = (days: string[]) =>
    chartPoints(
      days.map((day, n) => ({ day, n })),
      'day',
      'n'
    ).points.map((point) => point.tick);
  const march = (format: (day: string) => string) =>
    Array.from({ length: 30 }, (_, i) =>
      format(String(i + 1).padStart(2, '0'))
    );

  it('tells 30 daily timestamps apart, whatever their type', () => {
    for (const format of [
      (d: string) => `2024-03-${d}T00:00:00+00:00`,
      (d: string) => `2024-03-${d}T00:00:00`,
      (d: string) => `2024-03-${d}`,
    ]) {
      const ticks = ticksOf(march(format));
      expect(new Set(ticks).size).toBe(30);
      expect(ticks[0]).toBe('2024-03-01');
    }
  });

  it('adds the time once any point has one, and reads offsets in UTC', () => {
    expect(
      ticksOf([
        '2024-03-01T00:00:00+00:00',
        '2024-03-01T09:30:00+00:00',
        '2024-03-01T23:00:00-05:00',
      ])
    ).toEqual(['2024-03-01 00:00', '2024-03-01 09:30', '2024-03-02 04:00']);
  });

  it('keeps the clock of a timestamp with no offset, not the viewer’s zone', () => {
    expect(ticksOf(['2024-03-01T09:30:00', '2024-03-01 18:45:10'])).toEqual([
      '2024-03-01 09:30',
      '2024-03-01 18:45',
    ]);
  });

  it('drops the time once the span is long enough for days to tell ticks apart', () => {
    const days = Array.from({ length: 90 }, (_, i) => {
      const date = new Date(
        Date.UTC(2026, 8, 19 + i, (i * 7) % 24, (i * 13) % 60)
      );
      return date.toISOString();
    });
    const ticks = ticksOf(days);
    expect(ticks.every((tick) => /^\d{4}-\d{2}-\d{2}$/.test(tick ?? ''))).toBe(
      true
    );
    // ...and within a couple of days, keeps it.
    expect(ticksOf(days.slice(0, 3))[1]).toMatch(/\d{2}:\d{2}$/);
  });

  it('leaves other columns without ticks', () => {
    const { points } = chartPoints([{ k: 'a', n: 1 }], 'k', 'n');
    expect(points[0]?.tick).toBeUndefined();
  });
});

describe('tickPlacement', () => {
  it('centres a tick, and keeps one near an edge inside the canvas', () => {
    expect(tickPlacement(300, 100, 640)).toEqual({ x: 300, anchor: 'middle' });
    expect(tickPlacement(40, 104, 640)).toEqual({ x: 0, anchor: 'start' });
    expect(tickPlacement(620, 104, 640)).toEqual({ x: 640, anchor: 'end' });
  });
});

describe('xPositions', () => {
  const at = (days: number) => ({
    label: '',
    value: 1,
    time: Date.UTC(2026, 0, 1 + days),
  });

  it('spaces points by their dates', () => {
    const [a, b, c] = xPositions([at(0), at(1), at(31)], 0, 300, true);
    // 30 days apart is 30 times as wide as 1 day apart.
    expect((c! - b!) / (b! - a!)).toBeCloseTo(30);
  });

  it('keeps equal slots when not by time, and centres a single date', () => {
    const points = [at(0), at(1), at(31)];
    expect(xPositions(points, 0, 300, false)).toEqual([50, 150, 250]);
    expect(xPositions([at(5), at(5)], 0, 300, true)).toEqual([150, 150]);
  });
});

describe('hitAreas', () => {
  const bounds = { left: 0, right: 120, top: 0, bottom: 100 };

  it('tiles the plot, each point owning up to halfway to its neighbours', () => {
    expect(hitAreas([10, 20, 100], [50, 50, 50], bounds)).toEqual([
      { x: 0, width: 15, y: 0, height: 100 },
      { x: 15, width: 45, y: 0, height: 100 },
      { x: 60, width: 60, y: 0, height: 100 },
    ]);
  });

  it('gives points on one date a slice each, split by height between their values', () => {
    // Three points at x=20, at heights 70, 20 and 50 from the top of 100.
    const areas = hitAreas([10, 20, 20, 20, 100], [50, 70, 20, 50, 50], bounds);
    // They share the strip from 15 to 60...
    expect(areas.slice(1, 4).map(({ x, width }) => [x, width])).toEqual([
      [15, 45],
      [15, 45],
      [15, 45],
    ]);
    // ...and split it at 35 and 60: the highest value (y=20) owns the top.
    expect(areas.slice(1, 4).map(({ y, height }) => [y, height])).toEqual([
      [60, 40],
      [0, 35],
      [35, 25],
    ]);
  });

  it('lets every point be reached by hovering where it is drawn', () => {
    const xs = [10, 20, 20, 20, 100];
    const ys = [90, 70, 10, 50, 60];
    const areas = hitAreas(xs, ys, bounds);
    const ownerAt = (x: number, y: number) =>
      areas.findIndex(
        (area) =>
          x >= area.x &&
          x < area.x + area.width &&
          y >= area.y &&
          y < area.y + area.height
      );
    xs.forEach((x, index) => {
      expect(ownerAt(x, ys[index] ?? 0)).toBe(index);
    });
  });
});

describe('labelsThatFit', () => {
  it('skips a label that would run into the one before it', () => {
    // Two days apart in a month: the middle label is crowded out.
    const fits = labelsThatFit(
      [10, 14, 200],
      ['2026-01-01', '2026-01-02', '2026-01-31'],
      () => 60
    );
    expect([...fits]).toEqual([0, 2]);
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
