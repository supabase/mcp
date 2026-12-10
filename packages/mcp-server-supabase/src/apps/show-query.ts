/**
 * What `show_query` sends its view in the result's `_meta`, under
 * `VIEW_DATA_META_KEY`, and what `app_run_query` sends it when the user runs
 * the query again. The `mcp-ui` package imports these types type-only.
 * Fields may be added but never renamed or removed: a host can pair an older
 * view with a newer server, or the other way round.
 */
import type { z } from 'zod/v4';
import type { runQueryInputSchema } from '../tools/show-query-inputs.js';

/** Most rows `show_query` sends to its view. */
export const SHOW_QUERY_ROW_LIMIT = 1000;

/** One run of the query. */
export type QueryRunResult = {
  /** At most `SHOW_QUERY_ROW_LIMIT` rows, one object per row. */
  rows: Record<string, unknown>[];
  /**
   * Rows were dropped: more came back than `SHOW_QUERY_ROW_LIMIT`, or they
   * were too large to send together.
   */
  truncated: boolean;
  /** When the query ran, in epoch milliseconds. */
  ran_at: number;
  /** How long the query took, in milliseconds. */
  duration_ms: number;
};

export type ShowQueryViewData = QueryRunResult & {
  /** The query the view shows, as the model wrote it. */
  sql: string;
  /** A short title for the query, if the model gave one. */
  title?: string;
};

/** The app-only tool that runs the query again for the view. */
export type RunQueryToolName = 'app_run_query';

type RunQuerySchemaInput = z.input<typeof runQueryInputSchema>;

/**
 * The arguments a caller sends `app_run_query`. `project_id` is optional: a
 * project-scoped server drops it from the schema.
 */
export type RunQueryInput = Omit<RunQuerySchemaInput, 'project_id'> &
  Partial<Pick<RunQuerySchemaInput, 'project_id'>>;
