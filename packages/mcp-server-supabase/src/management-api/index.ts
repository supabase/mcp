import createClient, {
  type Client,
  type FetchResponse,
  type ParseAsResponse,
} from 'openapi-fetch';
import type {
  MediaType,
  ResponseObjectMap,
  SuccessResponse,
} from 'openapi-typescript-helpers';
import { z } from 'zod/v4';
import type { paths } from './types.js';

export function createManagementApiClient(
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

export type ManagementApiClient = Client<paths>;

export type SuccessResponseType<
  T extends Record<string | number, any>,
  Options,
  Media extends MediaType,
> = {
  data: ParseAsResponse<SuccessResponse<ResponseObjectMap<T>, Media>, Options>;
  error?: never;
  response: Response;
};

const errorSchema = z.object({
  message: z.string(),
});

// The API prefixes validation errors with the field name, e.g. `ref: ref must be exactly 20 characters long`.
const malformedRefMessagePattern = /^ref: /;

/**
 * Marks a response the upstream guard answered itself, without calling the
 * API. Defined here so the guard and the retry advice share it without an
 * import cycle.
 */
export const SHED_HEADER = 'X-Supabase-MCP-Shed';

// Gateway and availability failures: the request may succeed if sent again
// later. A plain 500 is left alone, since it can carry a useful upstream message.
export const unavailableStatuses: ReadonlySet<number> = new Set([
  502, 503, 504,
]);

// The HTTP-date form senders must use (RFC 9110 IMF-fixdate), such as
// `Wed, 21 Oct 2026 07:28:00 GMT`.
const httpDatePattern =
  /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/;

function parseHttpDate(value: string | null | undefined): number | undefined {
  const trimmed = value?.trim();
  if (!trimmed || !httpDatePattern.test(trimmed)) {
    return undefined;
  }
  const time = Date.parse(trimmed);
  return Number.isFinite(time) ? time : undefined;
}

/**
 * Seconds to wait from `Retry-After` (RFC 9110): a number of seconds or an
 * HTTP date. A date is measured against the response's own `Date` header when
 * it has one, so a wrong local clock doesn't change the wait.
 */
function getRetryAfterHeaderSeconds(headers: Headers): number | undefined {
  const value = headers.get('Retry-After')?.trim();
  if (value && /^\d+$/.test(value)) {
    return Math.max(1, Number(value));
  }
  const retryAt = parseHttpDate(value);
  if (retryAt === undefined) {
    return undefined;
  }
  const now = parseHttpDate(headers.get('Date')) ?? Date.now();
  return Math.max(1, Math.ceil((retryAt - now) / 1000));
}

/**
 * Seconds to wait before retrying a rate-limited call, from
 * `X-RateLimit-Reset` (what the Management API sends: seconds until the window
 * resets) or, failing that, `Retry-After`.
 */
export function getRetryAfterSeconds(headers: Headers): number | undefined {
  const reset = headers.get('X-RateLimit-Reset')?.trim();
  if (reset && /^\d+$/.test(reset)) {
    return Math.max(1, Number(reset));
  }
  return getRetryAfterHeaderSeconds(headers);
}

function formatSeconds(seconds: number): string {
  return `${seconds} second${seconds === 1 ? '' : 's'}`;
}

export type RetryLaterOptions = {
  /**
   * Sending the request again can't change data, as with a GET or SQL run
   * read-only. Leave it unset for anything that may write: a 502, 503 or 504
   * doesn't say whether the API applied the request before the gateway gave
   * up, so the agent is told to check the current state before resending.
   */
  retrySafe?: boolean;
};

/**
 * Returns an error telling the agent to wait before retrying when the
 * Management API is rate limiting (429) or unavailable (502, 503, 504), and
 * `undefined` for every other status. Agents read only the error text, so
 * without this they tend to retry at once and stay over the limit. The
 * upstream message, when the body has one, is kept for debugging.
 * Rate limits: https://supabase.com/docs/reference/api/introduction#rate-limits
 */
export function getRetryLaterError(
  response: Response,
  apiMessage?: string,
  { retrySafe = false }: RetryLaterOptions = {}
): Error | undefined {
  const { status } = response;
  const detail = apiMessage ? `: ${apiMessage.replace(/\.$/, '')}` : '';

  // A 429 is refused before the API acts on the request, so any request can
  // be sent again once the limit resets.
  if (status === 429) {
    const seconds = getRetryAfterSeconds(response.headers);
    const wait =
      seconds === undefined
        ? 'Wait before retrying'
        : `Retry after ${formatSeconds(seconds)}`;
    return Object.assign(
      new Error(
        `Supabase API rate limit reached (HTTP 429${detail}). ${wait}, not immediately or in a loop.`
      ),
      { status }
    );
  }

  if (unavailableStatuses.has(status)) {
    // Only `Retry-After` applies here: `X-RateLimit-Reset` describes the rate
    // limit window, not when the outage ends.
    const seconds = getRetryAfterHeaderSeconds(response.headers);
    const wait =
      seconds === undefined ? 'a short wait' : formatSeconds(seconds);
    // A shed response never reached the API, so the request can't have
    // taken effect.
    const retry =
      retrySafe || response.headers.has(SHED_HEADER)
        ? `Retry once after ${wait}`
        : `The request may still have taken effect, so check the current state before sending it again. If it did not, retry once after ${wait}`;
    return Object.assign(
      new Error(
        `Supabase API is temporarily unavailable (HTTP ${status}${detail}). This is not caused by your input. ${retry}, and tell the user if it keeps failing.`
      ),
      { status }
    );
  }

  return undefined;
}

export function assertSuccess<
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
      errorContent?.message,
      retryOptions
    );
    if (retryLaterError) {
      throw retryLaterError;
    }

    if (errorContent) {
      if (
        response.response.status === 400 &&
        malformedRefMessagePattern.test(errorContent.message)
      ) {
        throw new Error(
          `${errorContent.message.replace(/\.$/, '')}. Copy the ref exactly as returned by list_projects (id) or list_branches (project_ref), depending on whether you're working with the main project or a branch; do not retype or shorten it.`
        );
      }

      throw Object.assign(new Error(errorContent.message), {
        status: response.response.status,
      });
    }

    throw Object.assign(new Error(fallbackMessage), {
      status: response.response.status,
    });
  }
}

/**
 * Asserts success for project-scoped endpoints, mapping 403 responses to an
 * actionable message. A permission error on a specific project most commonly
 * means the access token is scoped to an organization that doesn't own the
 * project (e.g. the wrong organization was selected during OAuth login).
 *
 * Currently applied only to database operations (see AI-178). Before adopting
 * for other endpoints, check that a 403 there isn't better explained by plan
 * or role restrictions, where org-selection advice would mislead.
 */
export function assertProjectScopedSuccess<
  T extends Record<string | number, any>,
  Options,
  Media extends MediaType,
>(
  response: FetchResponse<T, Options, Media>,
  fallbackMessage: string,
  projectId: string,
  retryOptions?: RetryLaterOptions
): asserts response is SuccessResponseType<T, Options, Media> {
  if ('error' in response && response.response.status === 403) {
    const { data: errorContent } = errorSchema.safeParse(response.error);
    const apiMessage = (errorContent?.message ?? fallbackMessage).replace(
      /\.$/,
      ''
    );

    throw new Error(
      `${apiMessage}. Access to project '${projectId}' was denied. If this project exists, your access token may be scoped to a different organization: re-authenticate with the MCP server and select the organization that owns this project.`
    );
  }

  assertSuccess(response, fallbackMessage, retryOptions);
}
