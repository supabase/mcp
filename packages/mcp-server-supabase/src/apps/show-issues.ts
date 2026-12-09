/**
 * What `show_issues` sends its view in the result's `_meta`, under
 * `VIEW_DATA_META_KEY`. The `mcp-ui` package imports these types type-only.
 * Fields may be added but never renamed or removed: a host can pair an older
 * view with a newer server, or the other way round.
 */
import type { z } from 'zod/v4';
import type { IssueType } from '../issues.js';
import type { IssuesPage } from '../issues-page.js';
import type { paginateIssuesInputSchema } from '../tools/show-issues-inputs.js';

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
