/**
 * Parses what the server sends the query view: the `show_query` view data.
 * The view and the server can be different versions (a cached view, a saved
 * chat, a self-hosted server), so nothing is cast. Only the rows are
 * required; every other part falls back on its own.
 */
import type {
  QueryRunResult,
  ShowQueryViewData,
} from '@supabase/mcp-server-supabase/show-query';
import { z } from 'zod';

export const OUT_OF_STEP_MESSAGE =
  'This view and the server are out of step. Ask the assistant to show the query again.';

/** Absent when missing or not the expected type. */
const optional = <T extends z.ZodType>(schema: T) =>
  schema.optional().catch(undefined);

/** One run of the query: what `show_query` and `app_run_query` both send. */
const runResultSchema = z.object({
  rows: z.array(z.record(z.string(), z.unknown())),
  truncated: z.boolean().catch(false),
  ran_at: optional(z.number()),
  duration_ms: optional(z.number().nonnegative()),
});

const viewDataSchema = runResultSchema.extend({
  sql: z.string().catch(''),
  title: optional(z.string()),
});

export type ParsedRunResult = z.output<typeof runResultSchema>;
type ParsedViewData = z.output<typeof viewDataSchema>;

/**
 * The view's data from what the server sent. Throws `OUT_OF_STEP_MESSAGE`
 * when it isn't readable at all (an older server sends none).
 */
export function parseViewData(raw: unknown): ParsedViewData {
  const parsed = viewDataSchema.safeParse(raw);
  if (!parsed.success) throw new Error(OUT_OF_STEP_MESSAGE);
  return parsed.data;
}

/** A run of the query from `app_run_query`. Throws as `parseViewData` does. */
export function parseRunResult(raw: unknown): ParsedRunResult {
  const parsed = runResultSchema.safeParse(raw);
  if (!parsed.success) throw new Error(OUT_OF_STEP_MESSAGE);
  return parsed.data;
}

// Compile-time checks that the schema still matches the server's type, so a
// change on either side fails the type check.
type Assert<T extends true> = T;
export type SchemaChecks = [
  Assert<QueryRunResult extends ParsedRunResult ? true : false>,
  Assert<Required<ParsedRunResult> extends QueryRunResult ? true : false>,
  Assert<ShowQueryViewData extends ParsedViewData ? true : false>,
  Assert<Required<ParsedViewData> extends ShowQueryViewData ? true : false>,
];
