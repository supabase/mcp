import { z } from 'zod/v4';
import type { supabaseMcpToolSchemas } from './tools/tool-schemas.js';

// First protocol revision with per-request _meta envelopes.
export const MODERN_PROTOCOL_VERSION = '2026-07-28';

export const CURRENT_ELICITATION_TOOLS = [
  'create_project',
  'create_branch',
  'execute_sql',
  'apply_migration',
  'run_notebook',
  'delete_notebook',
] as const;

export type ElicitationToolName = (typeof CURRENT_ELICITATION_TOOLS)[number];

/**
 * The tools of MCP Apps views: the tools the model calls to open a view and
 * the app-only tools a view calls itself. Observation names them, so their
 * calls are not lumped into `'other'`. A tool may also be in
 * `CURRENT_ELICITATION_TOOLS`.
 *
 * Add a view's tools here. `satisfies` fails typecheck if a tool is renamed
 * or removed without this list.
 */
export const CURRENT_VIEW_TOOLS = [
  'create_project',
  'create_branch',
  'show_issues',
  'app_paginate_issues',
  'app_get_issue',
  'show_query',
  'app_run_query',
] as const satisfies readonly (keyof typeof supabaseMcpToolSchemas)[];

export type ViewToolName = (typeof CURRENT_VIEW_TOOLS)[number];

export const CURRENT_FEATURE_GROUPS = [
  'docs',
  'account',
  'database',
  'debugging',
  'development',
  'functions',
  'branching',
  'storage',
  'notebooks',
  'feedback',
] as const;

export const deprecatedFeatureGroupSchema = z.enum(['debug']);

export const currentFeatureGroupSchema = z.enum(CURRENT_FEATURE_GROUPS);

export const featureGroupSchema = z
  .union([deprecatedFeatureGroupSchema, currentFeatureGroupSchema])
  .transform((value) => {
    // Convert deprecated groups to their new name
    switch (value) {
      case 'debug':
        return 'debugging';
      default:
        return value;
    }
  });

export type FeatureGroup = z.infer<typeof featureGroupSchema>;
