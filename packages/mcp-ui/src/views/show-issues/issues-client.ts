import type {
  GetIssueInput,
  GetIssueToolName,
  IssueNotFoundCode,
  PaginateIssuesInput,
  PaginateIssuesToolName,
} from '@supabase/mcp-server-supabase/show-issues';
import type { CallTool } from '../../shared/call-tool';
import {
  type IssueSummary,
  type IssueType,
  type PageResult,
  type ParsedIssue,
  parseIssue,
  parseIssuesPage,
} from './issues-schema';

/** The app-only server tool that pages a project's issues for this view. */
export const PAGINATE_ISSUES_TOOL: PaginateIssuesToolName =
  'app_paginate_issues';

/** The app-only server tool that reads one issue in full for the detail. */
export const GET_ISSUE_TOOL: GetIssueToolName = 'app_get_issue';

/**
 * The `error.code` of an `app_get_issue` error when no check reports the
 * issue any more (`ISSUE_NOT_FOUND_CODE` in mcp-server-supabase
 * `src/apps/show-issues.ts`, which the view can't import at run time).
 */
export const ISSUE_NOT_FOUND_CODE: IssueNotFoundCode = 'issue_not_found';

export type FetchIssuesPageRequest = {
  type: IssueType;
  /** The previous page's `next_cursor`; `null` for the first page. */
  cursor: string | null;
  /**
   * Only when the view knows it (from the tool input or context): a
   * project-scoped server has no `project_id` input.
   */
  projectId?: string;
  /**
   * `false` for a first page without the counts, which then reads only
   * `type`. The server counts by default.
   */
  counts?: false;
};

/**
 * Reads one page of issues from the server. Throws a readable `Error` when
 * the call fails or the result isn't a page (see `parseIssuesPage`).
 */
export async function fetchIssuesPage(
  callTool: CallTool,
  { type, cursor, projectId, counts }: FetchIssuesPageRequest
): Promise<PageResult> {
  // Set key by key: properties spread into a literal escape the excess
  // property check, so a renamed parameter would still typecheck.
  const args: PaginateIssuesInput = {};
  if (projectId) args.project_id = projectId;
  args.type = type;
  if (cursor) args.cursor = cursor;
  if (counts === false) args.counts = false;
  const raw = await callTool<unknown>(PAGINATE_ISSUES_TOOL, args);
  return parseIssuesPage(raw);
}

/**
 * Reads one issue in full, for the row `issue`: by its id and its category,
 * so the server reads that check only and an id shared by two categories
 * can't return the other's. Throws a readable `Error` when the call fails or
 * the result isn't an issue (see `parseIssue`).
 */
export async function fetchIssue(
  callTool: CallTool,
  {
    issue,
    projectId,
  }: {
    issue: Pick<IssueSummary, 'id' | 'category'>;
    /** As for `fetchIssuesPage`. */
    projectId?: string;
  }
): Promise<ParsedIssue> {
  // Key by key, as in `fetchIssuesPage`.
  const args: GetIssueInput = { id: issue.id, category: issue.category };
  if (projectId) args.project_id = projectId;
  const raw = await callTool<unknown>(GET_ISSUE_TOOL, args);
  return parseIssue(raw);
}
