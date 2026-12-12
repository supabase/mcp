import type { Middleware } from 'openapi-fetch';
import {
  getRetryAfterSeconds,
  unavailableStatuses,
} from '../management-api/index.js';
import type { UpstreamStateStore } from './store.js';

/** Marks a response the guard answered itself, without calling the API. */
export const SHED_HEADER = 'X-Supabase-MCP-Shed';

export type UpstreamCallOutcome =
  /** 1xx to 3xx. */
  | 'ok'
  /** 4xx other than 429. */
  | 'client_error'
  /** 429 from the API. */
  | 'rate_limited'
  /** 502, 503 or 504 from the API. */
  | 'unavailable'
  /** Any other 5xx from the API. */
  | 'server_error'
  /** The request failed before a response arrived. */
  | 'network_error'
  /** The guard's `timeoutMs` deadline passed. */
  | 'timeout'
  /** The caller's signal aborted the request. */
  | 'cancelled'
  /** Not sent: the API said this key was out of requests until a reset. */
  | 'shed_rate_limit'
  /** Not sent: the circuit breaker for this endpoint was open. */
  | 'shed_breaker';

/** One upstream call. Holds no payloads, refs, principals or tokens. */
export type UpstreamCallEvent = Readonly<{
  /** OpenAPI path template, such as `/v1/projects/{ref}/database/query`. */
  endpoint: string;
  method: string;
  outcome: UpstreamCallOutcome;
  /** HTTP status; absent when no response arrived. */
  status?: number;
  durationMs: number;
  /** `X-RateLimit-Remaining` from the response, when present. */
  rateLimitRemaining?: number;
  /** Set when the state store failed and the guard let the call through. */
  storeError?: true;
}>;

export type UpstreamBreakerOptions = {
  /** Failures within `windowMs` that open the breaker. Defaults to 5. */
  failureThreshold?: number;
  /** Window in which failures are counted. Defaults to 30 seconds. */
  windowMs?: number;
  /** How long the breaker stays open before one probe goes through. Defaults to 5 seconds. */
  openMs?: number;
};

export type UpstreamGuardOptions = {
  /** State shared by every request in the process, or across processes. */
  store: UpstreamStateStore;
  /**
   * Whose rate-limit budget these calls use. The Management API tracks limits
   * by OAuth app, then by user, so a host should pass that identity when it
   * knows it.
   */
  principal: string | Promise<string>;
  breaker?: UpstreamBreakerOptions;
  /** Aborts upstream calls when the caller goes away, such as an HTTP request's signal. */
  signal?: AbortSignal;
  /** Deadline for each upstream call, in milliseconds. */
  timeoutMs?: number;
  /**
   * Receives one event per upstream call. It isn't awaited, and errors it
   * throws or promises it rejects are ignored.
   */
  onCall?: (event: UpstreamCallEvent) => void;
};

type CallState = {
  started: number;
  rateLimitKey?: string;
  breakerId: string;
  probe: boolean;
  storeError: boolean;
};

const DEFAULT_BREAKER = {
  failureThreshold: 5,
  windowMs: 30_000,
  openMs: 5_000,
} as const;

/**
 * Hashes an access token into a principal, so the raw token is never stored.
 */
export async function hashPrincipal(accessToken: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(accessToken)
  );
  const hex = Array.from(new Uint8Array(digest), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('');
  return `token:${hex}`;
}

/**
 * The project or organization a call is scoped to. The Management API applies
 * rate limits per project or organization, mostly named in the path.
 * `POST /v1/projects` is the exception: it is scoped to the
 * `organization_slug` in its body.
 */
async function getScope(
  request: Request,
  schemaPath: string,
  path: Record<string, unknown> | undefined
): Promise<string> {
  for (const name of ['ref', 'branch_id_or_ref'] as const) {
    const value = path?.[name];
    if (typeof value === 'string' && value) {
      return `project:${value}`;
    }
  }
  const slug = path?.slug;
  if (typeof slug === 'string' && slug) {
    return `org:${slug}`;
  }
  if (request.method === 'POST' && schemaPath === '/v1/projects') {
    try {
      // Read a clone so the body still reaches the API.
      const body: unknown = await request.clone().json();
      const bodySlug = (body as { organization_slug?: unknown } | null)
        ?.organization_slug;
      if (typeof bodySlug === 'string' && bodySlug) {
        return `org:${bodySlug}`;
      }
    } catch {
      // An unreadable body leaves the call at the account scope.
    }
  }
  return 'account';
}

function classify(status: number): UpstreamCallOutcome {
  if (status === 429) return 'rate_limited';
  if (unavailableStatuses.has(status)) return 'unavailable';
  if (status >= 500) return 'server_error';
  if (status >= 400) return 'client_error';
  return 'ok';
}

function parseCount(value: string | null): number | undefined {
  return value !== null && /^\d+$/.test(value.trim())
    ? Number(value.trim())
    : undefined;
}

function assertPositive(name: string, value: number, integer = false) {
  if (!(value > 0) || (integer && !Number.isInteger(value))) {
    throw new Error(
      `${name} must be a positive ${integer ? 'integer' : 'number'}`
    );
  }
}

/**
 * Creates `openapi-fetch` middleware that remembers what the Management API
 * reported across requests: rate limits until their reset, and endpoints that
 * keep failing. Calls that would fail anyway are answered locally with a 429 or
 * 503 instead of being sent. If the store fails, calls go through (fail open).
 */
export function createUpstreamGuard(options: UpstreamGuardOptions): Middleware {
  const { store, signal, timeoutMs, onCall } = options;
  const breaker = { ...DEFAULT_BREAKER, ...options.breaker };
  assertPositive('breaker.failureThreshold', breaker.failureThreshold, true);
  assertPositive('breaker.windowMs', breaker.windowMs);
  assertPositive('breaker.openMs', breaker.openMs);
  if (timeoutMs !== undefined) {
    assertPositive('timeoutMs', timeoutMs);
  }

  const principal = Promise.resolve(options.principal);
  // A rejected principal is handled per call; don't let it go unhandled.
  principal.catch(() => {});

  const calls = new Map<string, CallState>();

  function emit(event: UpstreamCallEvent) {
    if (!onCall) return;
    try {
      // Not awaited, so telemetry never delays a call. An async hook's
      // rejection is caught too, or Node would report it as unhandled.
      Promise.resolve(onCall(event)).catch(() => {});
    } catch {
      // Telemetry must never change a call's result.
    }
  }

  function shed(
    state: CallState,
    endpoint: string,
    method: string,
    reason: 'rate-limit' | 'breaker',
    seconds: number
  ): Response {
    const rateLimited = reason === 'rate-limit';
    // The wait goes in a header, which `assertSuccess` turns into the agent's
    // retry advice, so the message doesn't repeat it.
    const message = rateLimited
      ? 'request not sent, the limit is still in effect'
      : 'request not sent, recent calls to this endpoint failed';
    const status = rateLimited ? 429 : 503;
    emit({
      endpoint,
      method,
      outcome: rateLimited ? 'shed_rate_limit' : 'shed_breaker',
      status,
      durationMs: Date.now() - state.started,
      ...(state.storeError && { storeError: true }),
    });
    return new Response(
      JSON.stringify(
        endpoint.startsWith('/v2/') ? { error: { message } } : { message }
      ),
      {
        status,
        headers: {
          'Content-Type': 'application/json',
          [SHED_HEADER]: reason,
          [rateLimited ? 'X-RateLimit-Reset' : 'Retry-After']: String(seconds),
        },
      }
    );
  }

  async function recordFailure(state: CallState) {
    const { breakerId, probe } = state;
    const open = async () => {
      await store.set(
        `cb:open|${breakerId}`,
        String(Date.now() + breaker.openMs),
        breaker.openMs
      );
      // Marks the breaker as recovering once the open period ends.
      await store.set(
        `cb:trip|${breakerId}`,
        '1',
        breaker.openMs + breaker.windowMs
      );
    };
    if (probe) {
      await open();
      await store.delete(`cb:probe|${breakerId}`);
      return;
    }
    const failures = await store.increment(
      `cb:fail|${breakerId}`,
      breaker.windowMs
    );
    if (failures >= breaker.failureThreshold) {
      await open();
      await store.delete(`cb:fail|${breakerId}`);
    }
  }

  async function recordReachable(state: CallState) {
    const { breakerId, probe } = state;
    await store.delete(`cb:fail|${breakerId}`);
    if (probe) {
      await store.delete(`cb:trip|${breakerId}`);
      await store.delete(`cb:probe|${breakerId}`);
    }
  }

  return {
    async onRequest({ request, schemaPath, params, id }) {
      const scope = await getScope(request, schemaPath, params.path);
      const method = request.method;
      const endpointKey = `${method} ${schemaPath}`;
      const state: CallState = {
        started: Date.now(),
        breakerId: `${scope}|${endpointKey}`,
        probe: false,
        storeError: false,
      };

      // Two independent fail-open sections: a broken principal must not turn
      // off the breaker, which doesn't depend on it.
      try {
        state.rateLimitKey = `rl|${await principal}|${scope}|${endpointKey}`;
        const limitedUntil = Number(await store.get(state.rateLimitKey));
        if (limitedUntil > Date.now()) {
          const seconds = Math.ceil((limitedUntil - Date.now()) / 1000);
          return shed(state, schemaPath, method, 'rate-limit', seconds);
        }
      } catch {
        // Fail open: protecting the API is worth less than serving the call.
        state.storeError = true;
      }

      try {
        const openUntil = Number(await store.get(`cb:open|${state.breakerId}`));
        if (openUntil > Date.now()) {
          const seconds = Math.ceil((openUntil - Date.now()) / 1000);
          return shed(state, schemaPath, method, 'breaker', seconds);
        }
        if (await store.get(`cb:trip|${state.breakerId}`)) {
          // Recovering: exactly one request probes; the rest wait for it.
          const probeLeaseMs = timeoutMs ?? breaker.openMs;
          if (
            await store.acquire(`cb:probe|${state.breakerId}`, probeLeaseMs)
          ) {
            state.probe = true;
          } else {
            const seconds = Math.ceil(breaker.openMs / 1000);
            return shed(state, schemaPath, method, 'breaker', seconds);
          }
        }
      } catch {
        state.storeError = true;
      }

      calls.set(id, state);

      const signals = [
        request.signal,
        signal,
        timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs),
      ].filter((value): value is AbortSignal => value !== undefined);
      if (signals.length > 1) {
        // Keep the request's own signal: callers may set per-call timeouts.
        return new Request(request, { signal: AbortSignal.any(signals) });
      }
      return undefined;
    },

    async onResponse({ request, response, schemaPath, id }) {
      const state = calls.get(id);
      if (!state) return undefined;
      calls.delete(id);

      const { status } = response;
      const rateLimitRemaining = parseCount(
        response.headers.get('X-RateLimit-Remaining')
      );
      try {
        if (
          state.rateLimitKey &&
          (status === 429 || rateLimitRemaining === 0)
        ) {
          const seconds = getRetryAfterSeconds(response.headers);
          // Act only on what the API reports; never guess a window.
          if (seconds !== undefined) {
            await store.set(
              state.rateLimitKey,
              String(Date.now() + seconds * 1000),
              seconds * 1000
            );
          }
        }
        if (unavailableStatuses.has(status)) {
          await recordFailure(state);
        } else {
          // Any other answer, a plain 500 included, shows the endpoint is
          // reachable. A probe must end here, or the breaker stays half open.
          await recordReachable(state);
        }
      } catch {
        state.storeError = true;
      }

      emit({
        endpoint: schemaPath,
        method: request.method,
        outcome: classify(status),
        status,
        durationMs: Date.now() - state.started,
        ...(rateLimitRemaining !== undefined && { rateLimitRemaining }),
        ...(state.storeError && { storeError: true }),
      });
      return undefined;
    },

    async onError({ request, error, schemaPath, id }) {
      const state = calls.get(id);
      if (!state) return undefined;
      calls.delete(id);

      const name = (error as { name?: unknown } | null)?.name;
      const outcome: UpstreamCallOutcome =
        name === 'TimeoutError'
          ? 'timeout'
          : name === 'AbortError'
            ? 'cancelled'
            : 'network_error';
      try {
        if (outcome === 'cancelled') {
          // The API did nothing wrong; free the probe for another request.
          if (state.probe) {
            await store.delete(`cb:probe|${state.breakerId}`);
          }
        } else {
          await recordFailure(state);
        }
      } catch {
        state.storeError = true;
      }

      emit({
        endpoint: schemaPath,
        method: request.method,
        outcome,
        durationMs: Date.now() - state.started,
        ...(state.storeError && { storeError: true }),
      });
      // Returning nothing re-throws the original error.
      return undefined;
    },
  };
}
