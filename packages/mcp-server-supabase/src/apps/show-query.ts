/**
 * What `show_query` sends its view in the result's `_meta`, under
 * `VIEW_DATA_META_KEY`. The `mcp-ui` package imports these types type-only.
 * Fields may be added but never renamed or removed: a host can pair an older
 * view with a newer server, or the other way round.
 */

/** Most rows `show_query` sends to its view. */
export const SHOW_QUERY_ROW_LIMIT = 1000;

export type ShowQueryViewData = {
  /** The query the view shows, as the model wrote it. */
  sql: string;
  /** A short title for the query, if the model gave one. */
  title?: string;
  /** At most `SHOW_QUERY_ROW_LIMIT` rows, one object per row. */
  rows: Record<string, unknown>[];
  /** More rows came back than `SHOW_QUERY_ROW_LIMIT`, so the rest were dropped. */
  truncated: boolean;
  /** When the query ran, in epoch milliseconds. */
  ran_at: number;
  /** How long the query took, in milliseconds. */
  duration_ms: number;
};
