import createClient, {
  type Client,
  type FetchResponse,
  type ParseAsResponse,
} from 'openapi-fetch';
import type {
  MediaType,
  ResponseObjectMap,
  SuccessResponse as OpenApiSuccessResponse,
} from 'openapi-typescript-helpers';
import { z } from 'zod/v4';
import { ToolCallerError } from '@supabase/mcp-utils';
import {
  getRetryLaterError,
  type RetryLaterOptions,
} from '../management-api/index.js';
import type { paths } from './types.js';

export function createManagementApiV2Client(
  baseUrl: string,
  accessToken: string,
  headers: Record<string, string> = {}
) {
  return createClient<paths>({
    baseUrl,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...headers,
    },
  });
}

export type ManagementApiV2Client = Client<paths>;

type SuccessResponseType<
  T extends Record<string | number, any>,
  Options,
  Media extends MediaType,
> = {
  data: ParseAsResponse<
    OpenApiSuccessResponse<ResponseObjectMap<T>, Media>,
    Options
  >;
  error?: never;
  response: Response;
};

const errorSchema = z.object({
  error: z.object({
    message: z.string(),
  }),
});

/**
 * Asserts success for v2 (JSON:API-style) endpoints. Error bodies here are
 * shaped as `{ error: { message, code, ... } }`, unlike v1's flat
 * `{ message }` — so this can't reuse `assertSuccess` from `management-api`.
 */
export function assertSuccessV2<
  T extends Record<string | number, any>,
  Options,
  Media extends MediaType,
>(
  response: FetchResponse<T, Options, Media>,
  fallbackMessage: string,
  retryOptions?: RetryLaterOptions
): asserts response is SuccessResponseType<T, Options, Media> {
  if ('error' in response) {
    if (response.response.status === 401) {
      throw Object.assign(
        new Error(
          'Unauthorized. Please provide a valid access token to the MCP server via the --access-token flag or SUPABASE_ACCESS_TOKEN.'
        ),
        { status: 401 }
      );
    }

    const { data: errorContent } = errorSchema.safeParse(response.error);

    const retryLaterError = getRetryLaterError(
      response.response,
      errorContent?.error.message,
      retryOptions
    );
    if (retryLaterError) {
      throw retryLaterError;
    }

    if (errorContent) {
      const { message } = errorContent.error;
      const { status } = response.response;
      // A 4xx is the caller's request; a 429 can come from our own call volume, like pagination.
      throw Object.assign(
        status < 500 && status !== 429
          ? new ToolCallerError(message)
          : new Error(message),
        { status }
      );
    }

    throw Object.assign(new Error(fallbackMessage), {
      status: response.response.status,
    });
  }
}
