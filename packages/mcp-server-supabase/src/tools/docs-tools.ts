import { tool, ToolCallerError } from '@supabase/mcp-utils';
import { z } from 'zod/v4';
import type { ContentApiClient } from '../content-api/index.js';
import type { ToolDefs } from './util.js';

type DocsToolsOptions = {
  contentApiClient: ContentApiClient;
};

const searchDocsInputSchema = z.object({
  query: z.string().trim().min(1).max(500).optional(),
  limit: z
    .number()
    .int()
    .min(1)
    .max(10)
    .optional()
    .describe('Maximum results per source (default 3).'),
  path: z
    .string()
    .min(1)
    .max(512)
    .optional()
    .describe('Exact path from a search result.'),
  graphql_query: z
    .string()
    .optional()
    .describe('Deprecated. Use query or path instead.'),
});

const searchDocsOutputSchema = z.object({
  result: z.unknown(),
});

export const docsToolDefs = {
  search_docs: {
    parameters: searchDocsInputSchema,
    outputSchema: searchDocsOutputSchema,
    annotations: {
      title: 'Search docs',
      readOnlyHint: true,
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: false,
    },
  },
} as const satisfies ToolDefs;

export function getDocsTools({ contentApiClient }: DocsToolsOptions) {
  return {
    search_docs: tool({
      ...docsToolDefs.search_docs,
      description:
        'Search Supabase Docs and the Knowledge Base with query. Call again with a returned path to read the full result. Use href for results without a path. You should default to calling this even if you think you already know the answer, since the documentation is always being updated.',
      execute: async ({ query, limit, path, graphql_query }, ctx) => {
        const signal = ctx.mcpReq.signal;
        const hasSearchOptions = query !== undefined || limit !== undefined;
        if (
          query !== undefined &&
          path === undefined &&
          graphql_query === undefined
        ) {
          return {
            result: await contentApiClient.search(query, limit ?? 3, signal),
          };
        }
        if (
          !hasSearchOptions &&
          path !== undefined &&
          graphql_query === undefined
        ) {
          return { result: await contentApiClient.read(path, signal) };
        }
        if (
          !hasSearchOptions &&
          graphql_query !== undefined &&
          path === undefined
        ) {
          return {
            result: await contentApiClient.graphql.query({
              query: graphql_query,
            }),
          };
        }
        throw new ToolCallerError(
          'Provide either query with an optional limit, or path.'
        );
      },
    }),
  };
}
