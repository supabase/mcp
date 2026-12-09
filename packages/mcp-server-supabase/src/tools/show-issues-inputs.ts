/**
 * The inputs of `show_issues`, `app_paginate_issues` and `app_get_issue`, apart from the other
 * debugging tools so the view's types (`src/apps/show-issues.ts`) can reach
 * them without pulling in the tools.
 */
import { z } from 'zod/v4';
import { issueCategorySchema, issueTypeSchema } from '../issues.js';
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
  counts: z
    .boolean()
    .default(true)
    .describe(
      "Whether a first page also counts each category's issues, which reads every category whatever the type. Pass false to read only the type; the page then has no counts. Later pages never count."
    ),
});

export const getIssueInputSchema = z.object({
  project_id: z.string(),
  id: z.string().describe('The id of an issue, as a page of issues gives it.'),
  category: issueCategorySchema.describe(
    "The issue's category, as a page of issues gives it. Only that category's check is read."
  ),
});
