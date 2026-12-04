/**
 * The inputs of `show_issues` and `app_paginate_issues`, apart from the other
 * debugging tools so the view's types (`src/apps/show-issues.ts`) can reach
 * them without pulling in the tools.
 */
import { z } from 'zod/v4';
import { issueTypeSchema } from '../issues.js';
import {
  ISSUES_PAGE_DEFAULT_LIMIT,
  ISSUES_PAGE_MAX_LIMIT,
} from '../issues-page.js';

export const SHOW_ISSUES_TYPE_DESCRIPTION =
  'Issue category to show. Defaults to "all" (all categories in one view). Only pass a single category when the user asks for just that one; opening a second view retires the first.';

export const showIssuesInputSchema = z.object({
  project_id: z.string(),
  type: issueTypeSchema.default('all').describe(SHOW_ISSUES_TYPE_DESCRIPTION),
});

export const paginateIssuesInputSchema = showIssuesInputSchema.extend({
  cursor: z
    .string()
    .optional()
    .describe(
      'The next_cursor of the previous page. Omit it for the first page.'
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(ISSUES_PAGE_MAX_LIMIT)
    .default(ISSUES_PAGE_DEFAULT_LIMIT),
});
