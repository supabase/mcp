import gqlmin from 'gqlmin';
import { z } from 'zod/v4';
import { GraphQLClient, type GraphQLRequest, type QueryFn } from './graphql.js';

const contentApiSchemaResponseSchema = z.object({
  schema: z.string(),
});

export type ContentApiClient = {
  loadSchema: () => Promise<string>;
  query: QueryFn;
  setUserAgent: (userAgent: string) => void;
};

export async function createContentApiClient(
  url: string,
  headers?: Record<string, string>,
  options?: { timeoutMs?: number }
): Promise<ContentApiClient> {
  const graphqlClient = new GraphQLClient({
    url,
    headers,
    timeoutMs: options?.timeoutMs,
  });

  return {
    // Content API provides schema string via `schema` query
    loadSchema: async () => {
      const response = await graphqlClient.query({ query: '{ schema }' });
      const { schema } = contentApiSchemaResponseSchema.parse(response);
      const minifiedSchema = gqlmin(schema);
      return minifiedSchema;
    },
    async query(request: GraphQLRequest) {
      return graphqlClient.query(request);
    },
    setUserAgent(userAgent: string) {
      graphqlClient.setUserAgent(userAgent);
    },
  };
}
