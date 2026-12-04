import { RESOURCE_URI_META_KEY } from '@modelcontextprotocol/ext-apps/server';
import {
  isCallToolResult,
  isInputRequiredResult,
  type ServerContext,
} from '@modelcontextprotocol/server';
import type { Tool } from '@supabase/mcp-utils';
import type { z } from 'zod/v4';
import type { ObservationFact } from '../observation.js';
import {
  DASHBOARD_URL_META_KEY,
  getMcpAppViewForUri,
  TELEMETRY_META_KEY,
  VIEW_INSTANCE_ID_META_KEY,
} from './index.js';
import type { McpAppsTelemetry } from './telemetry.js';

type SupabaseTool = Tool<z.ZodObject, z.ZodObject, ObservationFact>;

export type WithAppViewOptions = {
  appsEnabled: boolean;
  supportsApps: boolean;
  dashboardUrl: string;
  telemetry?: McpAppsTelemetry.Config;
};

/**
 * Wires MCP App view metadata and `mcp_apps_tool_call` telemetry onto a tool
 * that declares a UI resource. Strips UI metadata when apps are disabled.
 */
export function withAppView(
  tool: SupabaseTool,
  { appsEnabled, supportsApps, dashboardUrl, telemetry }: WithAppViewOptions
): SupabaseTool {
  const uiUri = getToolUiResourceUri(tool._meta);
  if (!tool._meta?.ui && uiUri === undefined) {
    return tool;
  }

  const view = getMcpAppViewForUri(uiUri);
  const viewInstanceIds =
    appsEnabled && view ? new WeakMap<ServerContext, string>() : undefined;

  const execute: SupabaseTool['execute'] | undefined = view
    ? async (args, callCtx, observation) => {
        let viewInstanceId: string | undefined;
        try {
          const result = await tool.execute(args, callCtx, observation);
          if (
            viewInstanceIds &&
            !isInputRequiredResult(result) &&
            !(isCallToolResult(result) && result.isError)
          ) {
            viewInstanceId = crypto.randomUUID();
            viewInstanceIds.set(callCtx, viewInstanceId);
          }
          return result;
        } finally {
          observation?.record({
            kind: 'mcp_apps_tool_call',
            view,
            ...(viewInstanceId && { view_instance_id: viewInstanceId }),
            apps_enabled: appsEnabled,
            trigger: 'agent',
          });
        }
      }
    : undefined;

  const originalResultMeta = tool.resultMeta;
  const resultMeta: SupabaseTool['resultMeta'] | undefined = supportsApps
    ? (result, callCtx) => {
        const base =
          typeof originalResultMeta === 'function'
            ? originalResultMeta(result, callCtx)
            : originalResultMeta;
        const viewInstanceId = viewInstanceIds?.get(callCtx);
        viewInstanceIds?.delete(callCtx);
        return {
          ...base,
          [DASHBOARD_URL_META_KEY]: dashboardUrl,
          ...(viewInstanceId && {
            [VIEW_INSTANCE_ID_META_KEY]: viewInstanceId,
            ...(telemetry && { [TELEMETRY_META_KEY]: { ...telemetry } }),
          }),
        };
      }
    : originalResultMeta;

  if (!appsEnabled) {
    const {
      ui: _ui,
      [RESOURCE_URI_META_KEY]: _uri,
      ...meta
    } = tool._meta ?? {};
    return {
      ...tool,
      _meta: Object.keys(meta).length > 0 ? meta : undefined,
      ...(resultMeta !== undefined && { resultMeta }),
      ...(execute && { execute }),
    };
  }

  return {
    ...tool,
    ...(resultMeta !== undefined && { resultMeta }),
    ...(execute && { execute }),
  };
}

function getToolUiResourceUri(meta: Record<string, unknown> | undefined) {
  const ui = meta?.ui;
  if (typeof ui === 'object' && ui !== null && 'resourceUri' in ui) {
    return ui.resourceUri;
  }
  return meta?.[RESOURCE_URI_META_KEY];
}
