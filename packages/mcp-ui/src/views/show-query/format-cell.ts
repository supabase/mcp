export type CellKind = 'null' | 'number' | 'text';

/** The text a result cell shows, and what kind of value it is. */
export function formatCell(value: unknown): { text: string; kind: CellKind } {
  if (value === null || value === undefined) {
    return { text: 'NULL', kind: 'null' };
  }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return { text: String(value), kind: 'number' };
  }
  if (typeof value === 'string') return { text: value, kind: 'text' };
  if (typeof value === 'object') {
    // json and jsonb columns, and arrays.
    return { text: JSON.stringify(value), kind: 'text' };
  }
  return { text: String(value), kind: 'text' };
}

/** Every column that appears in the rows, in order of first appearance. */
export function columnsOf(rows: readonly Record<string, unknown>[]) {
  const columns = new Set<string>();
  for (const row of rows) {
    for (const column of Object.keys(row)) columns.add(column);
  }
  return [...columns];
}

/** "12 ms" under a second, "1.2 s" from there. */
export function formatDuration(ms: number) {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
}
