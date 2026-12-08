/**
 * What `show_issues` sends its view in the result's `_meta`, under
 * `VIEW_DATA_META_KEY`. The `mcp-ui` package imports these types type-only.
 * Fields may be added but never renamed or removed: a host can pair an older
 * view with a newer server, or the other way round.
 */
import type { z } from 'zod/v4';
import type { IssueType } from '../issues.js';
import type { IssuesPage } from '../issues-page.js';
import type {
  getIssueInputSchema,
  paginateIssuesInputSchema,
} from '../tools/show-issues-inputs.js';

export type { Issue } from '../issues.js';
export type {
  IssueCounts,
  IssueSummary,
  IssuesPage,
} from '../issues-page.js';

/**
 * Project and connection facts that the view puts in the messages it sends
 * the assistant.
 */
export type PromptContext = {
  project: {
    id: string;
  };
  connection: {
    readOnly: boolean;
    /** The project this connection is limited to, if any. */
    scopedProjectId: string | null;
  };
};

/**
 * What the view asks `app_paginate_issues` for, so it never has to work it
 * out from the tool input, which a host may send late or not at all.
 */
export type PagingScope = {
  /** The type the first page was cut for, after the default. */
  type: IssueType;
  /**
   * The `project_id` argument to send, or `null` on a project-scoped server,
   * whose tool takes none.
   */
  project_id: string | null;
};

export type ShowIssuesViewData = {
  /** The first page of issues. */
  page: IssuesPage;
  paging: PagingScope;
  /** When and for which project the view was opened. */
  opened: { at: number; project: string };
  /**
   * The host's id for the conversation the view opened in (ChatGPT's
   * `openai/session`), when the host sends one. Views only retire older
   * views in the same conversation. Absent on other hosts.
   */
  conversation_scope?: string;
  context: PromptContext;
};

/**
 * The `error.code` in the JSON of an `app_paginate_issues` error result when
 * the cursor is malformed or was made for another request. The view starts
 * over from the first page on it. The text beside it is for the model.
 */
export const INVALID_CURSOR_CODE = 'invalid_cursor';
export type InvalidCursorCode = typeof INVALID_CURSOR_CODE;

/** The app-only tool that pages issues for the view. */
export type PaginateIssuesToolName = 'app_paginate_issues';

type PaginateIssuesSchemaInput = z.input<typeof paginateIssuesInputSchema>;

/**
 * The arguments a caller sends `app_paginate_issues`. `project_id` is
 * optional: a project-scoped server drops it from the schema.
 */
export type PaginateIssuesInput = Omit<
  PaginateIssuesSchemaInput,
  'project_id'
> &
  Partial<Pick<PaginateIssuesSchemaInput, 'project_id'>>;

/**
 * The app-only tool that reads one issue in full, with its description, docs
 * link and affected objects, for the view's detail.
 */
export type GetIssueToolName = 'app_get_issue';

type GetIssueSchemaInput = z.input<typeof getIssueInputSchema>;

/**
 * The arguments a caller sends `app_get_issue`. `project_id` is optional: a
 * project-scoped server drops it from the schema. `category`, the row's
 * category, is optional too: with it the server reads only that check, and
 * matches the issue on category and id.
 */
export type GetIssueInput = Omit<GetIssueSchemaInput, 'project_id'> &
  Partial<Pick<GetIssueSchemaInput, 'project_id'>>;

/**
 * The `error.code` in the JSON of an `app_get_issue` error result when every
 * check was read and none reports the issue, so it is no longer an issue. The
 * text beside it is for the model.
 */
export const ISSUE_NOT_FOUND_CODE = 'issue_not_found';
export type IssueNotFoundCode = typeof ISSUE_NOT_FOUND_CODE;
