import { isDateColumn } from './chart-columns';
import { formatCell } from './format-cell';

/**
 * A null value is a row with no number: an empty slot on the chart. `time` is
 * the X date in ms, when the chart can be spaced by time.
 */
export type ChartPoint = {
  label: string;
  value: number | null;
  time?: number;
  /** The axis text of a date: its day, and its time when the data has times. */
  tick?: string;
};

function toNumber(value: unknown): number | undefined {
  if (typeof value === 'number')
    return Number.isFinite(value) ? value : undefined;
  if (typeof value === 'bigint') return Number(value);
  if (typeof value === 'string' && value.trim() !== '') {
    const number = Number(value);
    return Number.isFinite(number) ? number : undefined;
  }
  return undefined;
}

/**
 * Beyond this span, ticks are further apart than a day, so each reads as a
 * different day without its time.
 */
const MAX_TIMED_SPAN_MS = 10 * 24 * 60 * 60 * 1000;

/**
 * The points of a chart: one per row, labelled by the X column, valued by the
 * Y column. A row with no number keeps its slot, empty. Every row is drawn,
 * but for those with no date when X is dates, which `omitted` counts. A query
 * that returns too many rows has a LIMIT to add.
 */
export function chartPoints(
  rows: readonly Record<string, unknown>[],
  x: string,
  y: string
) {
  // A row with no date has no place on a time axis, and drawing it anywhere
  // would invent when it happened, so it is left off. It stays in the table.
  const isDates = isDateColumn(rows, x);
  const drawn = isDates
    ? rows.filter((row) => Number.isFinite(timeOf(row[x])))
    : rows;
  // Dates run left to right, oldest first, whatever the query's ORDER BY:
  // `ORDER BY created_at DESC` would otherwise draw time backwards.
  const ordered = isDates
    ? [...drawn].sort((a, b) => timeOf(a[x]) - timeOf(b[x]))
    : drawn;
  const parts = isDates ? ordered.map((row) => dateParts(row[x])) : [];
  // A day alone reads best. Only within a short span, where ticks fall on the
  // same day, is the time of day worth its width.
  const first = ordered[0] ? timeOf(ordered[0][x]) : 0;
  const last = ordered.at(-1) ? timeOf(ordered.at(-1)?.[x]) : 0;
  const hasTimes =
    last - first < MAX_TIMED_SPAN_MS &&
    parts.some((part) => part.time !== '00:00');
  const points: ChartPoint[] = ordered.map((row, index) => {
    const part = parts[index];
    return {
      label: formatCell(row[x]).text,
      value: toNumber(row[y]) ?? null,
      ...(isDates && {
        time: timeOf(row[x]),
        tick: hasTimes ? `${part?.day} ${part?.time}` : part?.day,
      }),
    };
  });
  return { points, omitted: rows.length - drawn.length };
}

/**
 * The day (`2024-03-01`) and time (`13:05`) of a date, in UTC. A timestamp with
 * no offset has no zone to convert from, so it keeps the clock it was written
 * with, rather than shifting by the viewer's time zone.
 */
function dateParts(value: unknown) {
  const text = String(value).trim();
  const clock = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})/.exec(text);
  const hasOffset = /(?:Z|[+-]\d{2}(?::?\d{2})?)$/i.test(
    text.slice(clock?.[0].length ?? text.length)
  );
  if (clock?.[1] && clock[2] && !hasOffset) {
    return { day: clock[1], time: clock[2] };
  }
  const iso = new Date(timeOf(value)).toISOString();
  return { day: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/** A date's time in ms, or NaN for no date. */
function timeOf(value: unknown) {
  return Date.parse(String(value));
}

/**
 * The x of each point, within `width` from `left`. By time, a point sits at
 * its date between the first and the last, so a gap of a month is wider than
 * a gap of a day; otherwise points take equal slots. Both keep half a slot
 * clear at each end.
 */
export function xPositions(
  points: readonly ChartPoint[],
  left: number,
  width: number,
  byTime: boolean
) {
  const slot = width / points.length;
  if (!byTime) return points.map((_, index) => left + (index + 0.5) * slot);

  // `byTime` means every point has a time.
  const times = points.map((point) => point.time ?? 0);
  const first = Math.min(...times);
  const last = Math.max(...times);
  if (first === last) return times.map(() => left + width / 2);
  return times.map(
    (time) =>
      left + slot / 2 + ((time - first) / (last - first)) * (width - slot)
  );
}

/** The strip each x answers to: halfway to its left neighbour, to halfway to its right one. */
function hitStrips(xs: readonly number[], left: number, right: number) {
  return xs.map((x, index) => {
    const start = index === 0 ? left : ((xs[index - 1] ?? x) + x) / 2;
    const end =
      index === xs.length - 1 ? right : (x + (xs[index + 1] ?? x)) / 2;
    return { x: start, width: end - start };
  });
}

/**
 * The area each point answers to when hovered. The areas tile the plot
 * (`left`..`right`, `top`..`bottom`): each date gets a strip, from halfway to
 * its neighbours on either side. Points that share a date share that strip,
 * split by height at the midpoints between their values (`ys`), so each of
 * them can be reached.
 */
export function hitAreas(
  xs: readonly number[],
  ys: readonly number[],
  bounds: { left: number; right: number; top: number; bottom: number }
) {
  // Points on the same x are next to each other, as dates run in order.
  const columns: number[][] = [];
  xs.forEach((x, index) => {
    const last = columns.at(-1);
    if (last && xs[last[0] ?? 0] === x) last.push(index);
    else columns.push([index]);
  });
  const strips = hitStrips(
    columns.map((column) => xs[column[0] ?? 0] ?? 0),
    bounds.left,
    bounds.right
  );

  const areas: { x: number; width: number; y: number; height: number }[] = [];
  columns.forEach((column, columnIndex) => {
    const strip = strips[columnIndex] ?? { x: bounds.left, width: 0 };
    // Highest on the chart first.
    const byHeight = [...column].sort((a, b) => (ys[a] ?? 0) - (ys[b] ?? 0));
    byHeight.forEach((index, rank) => {
      const y = ys[index] ?? 0;
      const above = byHeight[rank - 1];
      const below = byHeight[rank + 1];
      const start =
        above === undefined ? bounds.top : ((ys[above] ?? 0) + y) / 2;
      const end =
        below === undefined ? bounds.bottom : (y + (ys[below] ?? 0)) / 2;
      areas[index] = { ...strip, y: start, height: end - start };
    });
  });
  return areas;
}

/**
 * The points to label on a time axis: from the left, each label that does not
 * run into the one before it. `widthOf` is a label's width.
 */
export function labelsThatFit(
  xs: readonly number[],
  labels: readonly string[],
  widthOf: (label: string) => number,
  gap = 8
) {
  const fits = new Set<number>();
  let edge = Number.NEGATIVE_INFINITY;
  labels.forEach((label, index) => {
    const width = widthOf(label);
    const x = xs[index] ?? 0;
    if (x - width / 2 >= edge + gap) {
      fits.add(index);
      edge = x + width / 2;
    }
  });
  return fits;
}

/**
 * An axis that always includes zero, with round ticks: bars start at zero,
 * and a line's slope is not exaggerated. Undefined when the values are so
 * large that the axis overflows a number, as there is nothing to draw it on.
 */
export function niceScale(values: readonly number[], targetTicks = 4) {
  const low = Math.min(0, ...values);
  let high = Math.max(0, ...values);
  if (low === high) high = low + 1;

  const raw = (high - low) / targetTicks;
  const magnitude = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / magnitude;
  const step =
    (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) *
    magnitude;

  const min = Math.floor(low / step) * step;
  const max = Math.ceil(high / step) * step;
  if (!Number.isFinite(max - min) || !(step > 0)) return undefined;

  // Counted, not looped until the end: a bound that never arrives would hang.
  const count = Math.round((max - min) / step);
  const ticks = Array.from({ length: count + 1 }, (_, index) =>
    // Drop the float noise of repeated addition (0.1 + 0.2).
    Number((min + index * step).toPrecision(12))
  );
  return { min, max, ticks };
}

/**
 * The labels of the ticks: 1.2K, not 1200. Small steps get the decimals they
 * need to stay apart (0.01, 0.02), as rounding to one would label them all 0.
 */
export function formatTicks(ticks: readonly number[]) {
  const step = ticks.length > 1 ? Math.abs(ticks[1]! - ticks[0]!) : 0;
  const decimals = step > 0 && step < 1 ? Math.ceil(-Math.log10(step)) : 0;
  const format = new Intl.NumberFormat('en', {
    notation: 'compact',
    maximumFractionDigits: Math.min(Math.max(1, decimals), 20),
  });
  return ticks.map((tick) => format.format(tick));
}

/** A category label cut to fit under its bar. */
export function truncateLabel(label: string, max = 10) {
  return label.length > max ? `${label.slice(0, max - 1)}…` : label;
}

/**
 * Where a tick of `width` goes under a point at `center`, on a canvas `canvas`
 * wide: centred, unless that would run past an edge, and then it starts or
 * ends at the edge instead of being clipped.
 */
export function tickPlacement(center: number, width: number, canvas: number) {
  if (center - width / 2 < 0) return { x: 0, anchor: 'start' as const };
  if (center + width / 2 > canvas) {
    return { x: canvas, anchor: 'end' as const };
  }
  return { x: center, anchor: 'middle' as const };
}

/** What is written under a point: a date's tick, else its label cut to fit. */
export function tickText(point: ChartPoint) {
  return point.tick ?? truncateLabel(point.label);
}

/** Every nth label, so no more than `max` are drawn and they do not overlap. */
export const labelStep = (count: number, max = 8) =>
  Math.max(1, Math.ceil(count / max));

/**
 * The stretches of a line: runs of points with a number, split where a row
 * has none, so the line breaks at a gap instead of bridging it.
 */
export function lineRuns(points: readonly ChartPoint[]) {
  const runs: { index: number; value: number }[][] = [];
  let current: { index: number; value: number }[] = [];
  points.forEach((point, index) => {
    if (point.value === null) {
      if (current.length > 0) runs.push(current);
      current = [];
    } else {
      current.push({ index, value: point.value });
    }
  });
  if (current.length > 0) runs.push(current);
  return runs;
}
