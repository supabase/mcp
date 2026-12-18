import { isDateColumn } from './chart-columns';
import { formatCell } from './format-cell';

/** The most points one chart draws: past this, bars are slivers. */
export const MAX_CHART_POINTS = 50;

/**
 * A null value is a row with no number: an empty slot on the chart. `time` is
 * the X date in ms, when the chart can be spaced by time.
 */
export type ChartPoint = {
  label: string;
  value: number | null;
  time?: number;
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
 * The points of a chart: one per row, labelled by the X column, valued by the
 * Y column. A row with no number keeps its slot, empty. Past the cap, the
 * first rows are kept.
 */
export function chartPoints(
  rows: readonly Record<string, unknown>[],
  x: string,
  y: string
) {
  const shown = rows.slice(0, MAX_CHART_POINTS);
  // Dates run left to right, oldest first, whatever the query's ORDER BY:
  // `ORDER BY created_at DESC` would otherwise draw time backwards. Rows
  // without a date go last.
  const isDates = isDateColumn(shown, x);
  const ordered = isDates
    ? [...shown].sort((a, b) => timeOf(a[x]) - timeOf(b[x]))
    : shown;
  // A row with no date has no place on a time axis, so one makes the chart
  // keep to equal slots.
  const hasEveryDate =
    isDates && ordered.every((row) => Number.isFinite(timeOf(row[x])));
  const points: ChartPoint[] = ordered.map((row) => ({
    label: formatCell(row[x]).text,
    value: toNumber(row[y]) ?? null,
    ...(hasEveryDate && { time: timeOf(row[x]) }),
  }));
  return { points, total: rows.length };
}

/** A date's time, or infinity for no date, so such rows sort last. */
function timeOf(value: unknown) {
  const time = Date.parse(String(value));
  return Number.isNaN(time) ? Number.POSITIVE_INFINITY : time;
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

/**
 * The strip each point answers to: from halfway to its left neighbour to
 * halfway to its right one, so the strips tile the plot without gaps.
 */
export function hitStrips(xs: readonly number[], left: number, right: number) {
  return xs.map((x, index) => {
    const start = index === 0 ? left : ((xs[index - 1] ?? x) + x) / 2;
    const end =
      index === xs.length - 1 ? right : (x + (xs[index + 1] ?? x)) / 2;
    return { x: start, width: end - start };
  });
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
