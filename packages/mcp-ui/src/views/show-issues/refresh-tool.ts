/**
 * `refresh_issues_view`, the view tool the model calls after it changes the
 * project. No `app_` prefix: that marks a server tool only the view calls,
 * and this is the opposite, a view tool the model calls.
 */
import type { McpViewTool } from '../../shared/use-view-tools';
import type { IssueCategory, IssueCheck } from './issues-schema';
import type { IssuesView } from './use-issues';

export const REFRESH_TOOL_NAME = 'refresh_issues_view';

export const REFRESH_TOOL_DESCRIPTION =
  "In the open issues view, reload the project's issues. Call this after you change the project so the user sees current issues.";

/**
 * The host doesn't let the view call tools, or a newer view retired it.
 * Opening a new view is a reload too.
 */
export const CANNOT_RELOAD_MESSAGE =
  "This issues view can't reload. Call show_issues to open a new one.";

/**
 * How many issues the list had before a reload and after, where known, and
 * the reloaded page's checks.
 */
export type ReloadResult = {
  before?: number;
  after?: number;
  checks?: IssueCheck[];
};

/** Reloads the list from the first page; rejects with why it failed. */
export type Reload = () => Promise<ReloadResult>;

const issueCount = (count: number) =>
  `${count} ${count === 1 ? 'issue' : 'issues'}`;

/** "health", "security and health", "security, performance and health". */
function joinChecks(types: IssueCategory[]) {
  return types.length > 1
    ? `${types.slice(0, -1).join(', ')} and ${types.at(-1)}`
    : (types[0] ?? '');
}

/** Why no issue count is given when none of the checks could be read. */
export const noChecksReadMessage = (unavailable: IssueCategory[]) =>
  `Issues could not be reloaded: the ${joinChecks(unavailable)} ${unavailable.length === 1 ? 'check is' : 'checks are'} unavailable. This does not mean the project has no issues.`;

/**
 * Whether none of the checks could be read: some were unavailable and none
 * complete. Then a reload fails rather than give a count that reads as clean.
 */
export const noChecksRead = (checks: IssueCheck[] = []) =>
  checks.some((check) => check.status === 'unavailable') &&
  !checks.some((check) => check.status === 'complete');

/** "Issues reloaded: 21 issues, was 23.", or as much of it as is known. */
function countSummary(before: number | undefined, after: number | undefined) {
  if (after === undefined) {
    return before === undefined
      ? 'Issues reloaded.'
      : `Issues reloaded. There ${before === 1 ? 'was' : 'were'} ${issueCount(before)} before.`;
  }
  return before === undefined
    ? `Issues reloaded: ${issueCount(after)}.`
    : `Issues reloaded: ${issueCount(after)}, was ${before}.`;
}

/**
 * The counts, labelled partial when some checks could not be read. Throws
 * `noChecksReadMessage` when none could: a count of 0 would read as a clean
 * project.
 */
export function reloadSummary({ before, after, checks = [] }: ReloadResult) {
  const unavailable = checks
    .filter((check) => check.status === 'unavailable')
    .map((check) => check.type);
  if (unavailable.length === 0) return countSummary(before, after);
  if (noChecksRead(checks)) {
    throw new Error(noChecksReadMessage(unavailable));
  }
  const one = unavailable.length === 1;
  return `${countSummary(before, after)} Partial: the ${joinChecks(unavailable)} ${one ? 'check' : 'checks'} could not be read, so ${one ? 'its' : 'their'} issues are not counted.`;
}

/**
 * The tool for the issues view as `issues` has it: it reloads a list that
 * can, and fails with `CANNOT_RELOAD_MESSAGE` otherwise. A retired view
 * disables it: the host sends a view tool call to any one of the views that
 * have it, so only the active view keeps it.
 */
export function refreshTool(issues: IssuesView): McpViewTool {
  const reload =
    issues.status === 'active' && issues.server.kind === 'tools'
      ? issues.server.reload
      : undefined;
  return {
    name: REFRESH_TOOL_NAME,
    description: REFRESH_TOOL_DESCRIPTION,
    handler: async () => {
      if (!reload) throw new Error(CANNOT_RELOAD_MESSAGE);
      return reloadSummary(await reload());
    },
    disabled: issues.status === 'retired',
  };
}
