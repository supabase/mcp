/**
 * The inputs of `show_query` and `app_run_query`, apart from the other
 * database tools so the view's types (`src/apps/show-query.ts`) can reach
 * them without pulling in the tools.
 */
import { z } from 'zod/v4';

export const runQueryInputSchema = z.object({
  project_id: z.string(),
  sql: z
    .string()
    .min(1)
    .describe(
      'The read-only SQL to show and run. Include an ORDER BY and a LIMIT.'
    ),
});

export const showQueryInputSchema = runQueryInputSchema.extend({
  title: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe('A short title for the query, such as "Newest users".'),
});
