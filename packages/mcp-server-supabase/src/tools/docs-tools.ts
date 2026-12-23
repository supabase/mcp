import { tool } from '@supabase/mcp-utils';
import { source } from 'common-tags';
import { z } from 'zod/v4';
import type { ContentApiClient } from '../content-api/index.js';
import type { ToolDefs } from './util.js';

type DocsToolsOptions = {
  contentApiClient: ContentApiClient;
};

const searchDocsInputSchema = z.object({
  graphql_query: z.string().describe('GraphQL query string'),
});

const searchDocsOutputSchema = z.object({
  result: z.unknown().describe('GraphQL query result'),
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
      description: async () => {
        let schema: string;
        try {
          schema = await contentApiClient.loadSchema();
        } catch {
          // The schema only helps write queries. If the Content API is down,
          // list the tool without it rather than failing the whole tools/list.
          return source`
            Search the Supabase documentation using GraphQL. The GraphQL schema for this tool could not be loaded right now, so stick to queries like the example below.
            Example: \`{ searchDocs(query: "row level security", limit: 5) { nodes { title href content } } }\`
            You should default to calling this even if you think you already know the answer, since the documentation is always being updated.
          `;
        }

        return source`
          Search the Supabase documentation using GraphQL. Must be a valid GraphQL query that uses only the fields, arguments and types defined in the schema below; anything else fails.
          Example: \`{ searchDocs(query: "row level security", limit: 5) { nodes { title href content } } }\`
          You should default to calling this even if you think you already know the answer, since the documentation is always being updated.

          Below is the GraphQL schema for this tool:

          ${schema}
        `;
      },
      execute: async ({ graphql_query }) => {
        const result = await contentApiClient.query({ query: graphql_query });
        return { result };
      },
    }),
  };
}
