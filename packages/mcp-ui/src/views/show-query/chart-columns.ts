import { columnsOf } from './format-cell';

/** A number, or text that is one: Postgres sends `numeric` and `bigint` as text. */
function isNumeric(value: unknown) {
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'bigint') return true;
  return (
    typeof value === 'string' &&
    /^\s*-?\d+(\.\d+)?([eE][+-]?\d+)?\s*$/.test(value)
  );
}

/**
 * The columns whose every value is numeric, ignoring nulls. A column with no
 * value at all is not: there is nothing to draw.
 */
export function numericColumnsOf(rows: readonly Record<string, unknown>[]) {
  return columnsOf(rows).filter((column) => {
    const values = rows
      .map((row) => row[column])
      .filter((value) => value !== null && value !== undefined);
    return values.length > 0 && values.every(isNumeric);
  });
}

/** The axes a chart of the rows uses: the user's picks where they still apply. */
export type ChartAxes = {
  columns: string[];
  numericColumns: string[];
  x: string | undefined;
  y: string | undefined;
};

/**
 * Resolves the axes. A pick that is not in the rows any more (a new run has
 * other columns) falls back on a default: Y is the first numeric column, X
 * the first other column that is not numeric, else the first other column.
 */
export function resolveAxes(
  rows: readonly Record<string, unknown>[],
  picked: { x?: string; y?: string }
): ChartAxes {
  const columns = columnsOf(rows);
  const numericColumns = numericColumnsOf(rows);

  const y =
    picked.y !== undefined && numericColumns.includes(picked.y)
      ? picked.y
      : numericColumns[0];
  const others = columns.filter((column) => column !== y);
  const x =
    picked.x !== undefined && columns.includes(picked.x)
      ? picked.x
      : (others.find((column) => !numericColumns.includes(column)) ??
        others[0] ??
        columns[0]);

  return { columns, numericColumns, x, y };
}

/** An ISO date or timestamp, which is how Postgres dates reach JSON. */
const ISO_DATE =
  /^\d{4}-\d{2}-\d{2}([T ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}(:?\d{2})?)?)?$/;

function isDate(value: unknown) {
  return (
    typeof value === 'string' &&
    ISO_DATE.test(value.trim()) &&
    Number.isFinite(Date.parse(value))
  );
}

/** Whether every value of the column is a date or timestamp, ignoring nulls. */
export function isDateColumn(
  rows: readonly Record<string, unknown>[],
  column: string | undefined
) {
  if (column === undefined) return false;
  const values = rows
    .map((row) => row[column])
    .filter((value) => value !== null && value !== undefined);
  return values.length > 0 && values.every(isDate);
}

/**
 * The chart type that suits the X column: a line for dates, which run in
 * order, and bars for categories.
 */
export function defaultChartType(
  rows: readonly Record<string, unknown>[],
  x: string | undefined
): 'bar' | 'line' {
  return isDateColumn(rows, x) ? 'line' : 'bar';
}
