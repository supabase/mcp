import type {
  RunQueryInput,
  RunQueryToolName,
} from '@supabase/mcp-server-supabase/show-query';
import type { CallTool } from '../../shared/call-tool';
import { type ParsedRunResult, parseRunResult } from './query-schema';

/** The app-only server tool that runs the query again for this view. */
export const RUN_QUERY_TOOL: RunQueryToolName = 'app_run_query';

/**
 * Runs the query again, read-only on the server. Throws a readable `Error`
 * when the call fails or the result isn't a run (see `parseRunResult`).
 */
export async function runQuery(
  callTool: CallTool,
  {
    sql,
    projectId,
  }: {
    sql: string;
    /**
     * Only when the view knows it (from the tool input): a project-scoped
     * server has no `project_id` input.
     */
    projectId?: string;
  }
): Promise<ParsedRunResult> {
  // Set key by key, so a renamed parameter fails the type check.
  const args: RunQueryInput = { sql };
  if (projectId) args.project_id = projectId;
  return parseRunResult(await callTool<unknown>(RUN_QUERY_TOOL, args));
}
