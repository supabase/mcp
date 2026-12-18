/**
 * How the tool call that opened the issues view went, as the view reads it:
 * still on its way, a list delivered, or no list. With it, the filter the
 * opening list is for and what every page fetch asks for
 * (`pageQueryScope`), where that is known. Pure.
 */
import type { ToolCallState } from '../../shared/use-mcp-view';
import {
  filterSchema,
  type IssueType,
  type ParsedPromptContext,
  parseViewData,
  type ViewDataResult,
} from './issues-schema';

/** What every page fetch asks for: the type, and `project_id` if any. */
export type PageQueryScope = { type: IssueType; projectId?: string };

export type Opening =
  /** The result isn't in: the filter is the type the tool was asked for. */
  | { status: 'opening'; filter: IssueType }
  /**
   * The result, read. `pageQueryScope` is its `paging`, which data from an
   * older server lacks: the view then loads nothing more rather than guess
   * (a missing tool input looks like a project-scoped server).
   */
  | {
      status: 'delivered';
      filter: IssueType;
      result: ViewDataResult;
      pageQueryScope?: PageQueryScope;
    }
  /**
   * No list: the call failed or was cancelled, or its result couldn't be
   * read. A call that gave no data can only be retried with the arguments it
   * was called with, so `pageQueryScope` is there only once the host has
   * sent them.
   */
  | {
      status: 'failed';
      filter: IssueType;
      reason: string;
      pageQueryScope?: PageQueryScope;
    };

export const CANCELLED_MESSAGE = 'The request was cancelled.';

/** The `type` `show_issues` was called with; the server's default is `all`. */
const issueTypeOf = (input: Record<string, unknown> | undefined) =>
  filterSchema.catch('all').parse(input?.type);

/** How the opening tool call went, from its state and its input. */
export function openingOf(
  toolCall: ToolCallState<unknown>,
  input: Record<string, unknown> | undefined
): Opening {
  const asked = issueTypeOf(input);
  const failed = (reason: string): Opening => {
    const projectId = input?.project_id;
    return {
      status: 'failed',
      filter: asked,
      reason,
      pageQueryScope: input && {
        type: asked,
        projectId: typeof projectId === 'string' ? projectId : undefined,
      },
    };
  };
  switch (toolCall.status) {
    case 'loading':
      return { status: 'opening', filter: asked };
    case 'error':
      return failed(toolCall.message);
    case 'cancelled':
      return failed(toolCall.reason ?? CANCELLED_MESSAGE);
    case 'ready': {
      // A result without view data (`undefined`) is read too, so the user
      // gets `OUT_OF_STEP_MESSAGE`, not a view that loads forever.
      let result: ViewDataResult;
      try {
        result = parseViewData(toolCall.data);
      } catch (err) {
        return failed(err instanceof Error ? err.message : String(err));
      }
      const { paging } = result.data;
      const pageQueryScope = paging && {
        type: paging.type,
        projectId: paging.project_id ?? undefined,
      };
      return {
        status: 'delivered',
        filter: pageQueryScope?.type ?? asked,
        result,
        pageQueryScope,
      };
    }
  }
}

/**
 * The project (and connection) the follow-up prompt names: the result's
 * context, else the project the page query scope asks for.
 */
export function promptContextOf(
  opening: Opening
): ParsedPromptContext | undefined {
  if (opening.status === 'opening') return undefined;
  const delivered =
    opening.status === 'delivered' ? opening.result.data.context : undefined;
  const projectId = opening.pageQueryScope?.projectId;
  return delivered ?? (projectId ? { project: { id: projectId } } : undefined);
}
