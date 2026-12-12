import createClient from 'openapi-fetch';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import {
  createUpstreamGuard,
  hashPrincipal,
  SHED_HEADER,
  type UpstreamCallEvent,
  type UpstreamGuardOptions,
} from './guard.js';
import { createMemoryUpstreamStore, type UpstreamStateStore } from './store.js';

const BASE_URL = 'https://api.test';
const QUERY = '/v1/projects/{ref}/database/query';
const MIGRATIONS = '/v1/projects/{ref}/database/migrations';
const ADVISORS = '/v2/projects/{ref}/advisors/run';

type Reply = Response | Error | ((request: Request) => Promise<Response>);

function reply(status: number, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify({ message: `upstream ${status}` }), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}

/** A reply that never settles until the request's signal aborts. */
function hang(): Reply {
  return (request) =>
    new Promise((_, reject) => {
      // Like fetch: a signal that aborted before the call rejects at once.
      // The 'abort' event fires only once, so a late listener would never run.
      if (request.signal.aborted) {
        reject(request.signal.reason);
        return;
      }
      request.signal.addEventListener(
        'abort',
        () => reject(request.signal.reason),
        { once: true }
      );
    });
}

function deferred() {
  let resolve!: (response: Response) => void;
  const promise = new Promise<Response>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

function setup(
  options: Partial<UpstreamGuardOptions> & { store?: UpstreamStateStore } = {}
) {
  const sent: Request[] = [];
  const replies: Reply[] = [];
  const events: UpstreamCallEvent[] = [];
  const store = options.store ?? createMemoryUpstreamStore();

  const client = createClient<any>({
    baseUrl: BASE_URL,
    fetch: async (request: Request) => {
      sent.push(request);
      const next = replies.shift() ?? reply(200);
      if (next instanceof Error) throw next;
      return typeof next === 'function' ? next(request) : next;
    },
  });
  client.use(
    createUpstreamGuard({
      principal: 'user-a',
      onCall: (event) => events.push(event),
      ...options,
      store,
    })
  );

  const query = (ref = 'proj1', init: { signal?: AbortSignal } = {}) =>
    client.POST(QUERY, {
      params: { path: { ref } },
      body: { query: 'select 1;' },
      ...init,
    });

  return { client, sent, replies, events, store, query };
}

function advance(ms: number) {
  vi.setSystemTime(Date.now() + ms);
}

beforeEach(() => {
  // Only Date is faked, so AbortSignal.timeout keeps real time.
  vi.useFakeTimers({ toFake: ['Date'] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('rate limits', () => {
  test('remembers a 429 until its reset and answers locally', async () => {
    const { sent, replies, events, query } = setup();
    replies.push(reply(429, { 'X-RateLimit-Reset': '30' }));

    expect((await query()).response.status).toBe(429);
    const shed = await query();

    expect(sent).toHaveLength(1);
    expect(shed.response.status).toBe(429);
    expect(shed.response.headers.get(SHED_HEADER)).toBe('rate-limit');
    expect(shed.response.headers.get('X-RateLimit-Reset')).toBe('30');
    expect(shed.error).toEqual({
      message: 'request not sent, the limit is still in effect',
    });
    expect(events.map((event) => event.outcome)).toEqual([
      'rate_limited',
      'shed_rate_limit',
    ]);

    advance(29_000);
    const later = await query();
    expect(later.response.headers.get('X-RateLimit-Reset')).toBe('1');
    expect(sent).toHaveLength(1);

    advance(1_000);
    await query();
    expect(sent).toHaveLength(2);
  });

  test('remembers a success that used the last request', async () => {
    const { sent, replies, events, query } = setup();
    replies.push(
      reply(200, { 'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': '10' })
    );

    await query();
    expect((await query()).response.headers.get(SHED_HEADER)).toBe(
      'rate-limit'
    );
    expect(sent).toHaveLength(1);
    expect(events[0]).toMatchObject({ outcome: 'ok', rateLimitRemaining: 0 });
  });

  test('keys limits by principal, project and endpoint', async () => {
    const store = createMemoryUpstreamStore();
    const userA = setup({ store, principal: 'user-a' });
    const userB = setup({ store, principal: 'user-b' });
    userA.replies.push(reply(429, { 'X-RateLimit-Reset': '30' }));
    await userA.query('proj1');

    await userB.query('proj1');
    await userA.query('proj2');
    await userA.client.GET(MIGRATIONS, { params: { path: { ref: 'proj1' } } });
    await userA.query('proj1');

    expect(userB.sent).toHaveLength(1);
    // proj2 and the migrations endpoint went upstream; the last call was shed.
    expect(userA.sent).toHaveLength(3);
    expect(userA.events.at(-1)?.outcome).toBe('shed_rate_limit');
  });

  test('ignores a 429 without reset headers', async () => {
    const { sent, replies, query } = setup();
    replies.push(reply(429));

    await query();
    await query();
    expect(sent).toHaveLength(2);
  });

  test('answers v2 endpoints with the v2 error shape', async () => {
    const { client, replies } = setup();
    replies.push(reply(429, { 'X-RateLimit-Reset': '5' }));
    const run = () =>
      client.POST(ADVISORS, { params: { path: { ref: 'proj1' } }, body: {} });

    await run();
    expect((await run()).error).toEqual({
      error: { message: 'request not sent, the limit is still in effect' },
    });
  });
});

describe('scopes', () => {
  test('account-level calls are keyed apart from project calls', async () => {
    const { client, sent, replies, query } = setup();
    replies.push(reply(429, { 'X-RateLimit-Reset': '30' }));

    await client.GET('/v1/projects', {});
    const shed = await client.GET('/v1/projects', {});

    expect(sent).toHaveLength(1);
    expect(shed.response.headers.get(SHED_HEADER)).toBe('rate-limit');

    await query('proj1');
    expect(sent).toHaveLength(2);
  });

  test('organization calls are keyed by slug', async () => {
    const { client, sent, replies } = setup();
    replies.push(reply(429, { 'X-RateLimit-Reset': '30' }));
    const get = (slug: string) =>
      client.GET('/v1/organizations/{slug}', { params: { path: { slug } } });

    await get('org-a');
    expect((await get('org-a')).response.headers.get(SHED_HEADER)).toBe(
      'rate-limit'
    );
    expect(sent).toHaveLength(1);

    await get('org-b');
    expect(sent).toHaveLength(2);
  });

  test('project creation is keyed by the organization in its body', async () => {
    const { client, sent, replies } = setup();
    replies.push(reply(429, { 'X-RateLimit-Reset': '30' }));
    const create = (organization_slug: string) =>
      client.POST('/v1/projects', {
        body: { name: 'app', region: 'us-east-1', organization_slug },
      });

    await create('org-a');
    expect((await create('org-a')).response.headers.get(SHED_HEADER)).toBe(
      'rate-limit'
    );
    expect(sent).toHaveLength(1);

    await create('org-b');
    expect(sent).toHaveLength(2);
    // Reading the slug must leave the body intact for the API.
    expect(await sent[1]?.json()).toMatchObject({ organization_slug: 'org-b' });
  });

  test('project creation with an unreadable body is still sent, keyed to the account', async () => {
    const { client, sent, replies } = setup();
    replies.push(reply(429, { 'X-RateLimit-Reset': '30' }));
    const create = () =>
      client.POST('/v1/projects', {
        body: {},
        bodySerializer: () => 'not json',
      });

    expect((await create()).response.status).toBe(429);
    expect(sent).toHaveLength(1);
    expect((await create()).response.headers.get(SHED_HEADER)).toBe(
      'rate-limit'
    );
  });
});

describe('circuit breaker', () => {
  test('opens after five unavailable responses for one project endpoint', async () => {
    const { sent, replies, events, query } = setup();
    replies.push(...[502, 503, 504, 503, 503].map((status) => reply(status)));
    for (let i = 0; i < 5; i++) await query();

    const shed = await query();
    expect(sent).toHaveLength(5);
    expect(shed.response.status).toBe(503);
    expect(shed.response.headers.get(SHED_HEADER)).toBe('breaker');
    expect(shed.response.headers.get('Retry-After')).toBe('5');
    expect(shed.error).toEqual({
      message: 'request not sent, recent calls to this endpoint failed',
    });
    expect(events.at(-1)?.outcome).toBe('shed_breaker');

    // Another project's breaker is separate.
    await query('proj2');
    expect(sent).toHaveLength(6);
  });

  test('a reachable response resets the failure count', async () => {
    const { sent, replies, query } = setup();
    replies.push(
      ...[503, 503, 503, 503, 404, 503, 503, 503, 503].map((status) =>
        reply(status)
      )
    );
    for (let i = 0; i < 9; i++) await query();

    await query();
    expect(sent).toHaveLength(10);
  });

  test('a plain 500 does not count as a failure', async () => {
    const { sent, replies, query } = setup();
    replies.push(...Array.from({ length: 5 }, () => reply(500)));
    for (let i = 0; i < 5; i++) await query();

    await query();
    expect(sent).toHaveLength(6);
  });

  test('lets one probe through after the open period and closes on success', async () => {
    const { sent, replies, events, query } = setup();
    replies.push(...Array.from({ length: 5 }, () => reply(503)));
    for (let i = 0; i < 5; i++) await query();
    advance(5_000);

    const probe = deferred();
    replies.push(() => probe.promise);
    const first = query();
    const second = await query();

    expect(second.response.headers.get(SHED_HEADER)).toBe('breaker');
    expect(sent).toHaveLength(6);

    probe.resolve(reply(200));
    expect((await first).response.status).toBe(200);

    await query();
    await query();
    expect(sent).toHaveLength(8);
    expect(events.slice(-2).map((event) => event.outcome)).toEqual([
      'ok',
      'ok',
    ]);
  });

  test('a probe answered with a plain 500 closes the breaker', async () => {
    const { sent, replies, query } = setup();
    replies.push(...Array.from({ length: 5 }, () => reply(503)), reply(500));
    for (let i = 0; i < 5; i++) await query();
    advance(5_000);

    // The API answered, so it is reachable even though the call failed.
    expect((await query()).response.status).toBe(500);
    await query();
    expect(sent).toHaveLength(7);
  });

  test('a failed probe opens the breaker again', async () => {
    const { sent, replies, query } = setup();
    replies.push(...Array.from({ length: 6 }, () => reply(503)));
    for (let i = 0; i < 5; i++) await query();
    advance(5_000);

    await query();
    const shed = await query();
    expect(sent).toHaveLength(6);
    expect(shed.response.headers.get('Retry-After')).toBe('5');
  });

  test('network errors count as failures and still reach the caller', async () => {
    const { sent, replies, events, query } = setup();
    replies.push(
      ...Array.from({ length: 5 }, () => new TypeError('fetch failed'))
    );
    for (let i = 0; i < 5; i++) {
      await expect(query()).rejects.toThrow('fetch failed');
    }

    expect(events.map((event) => event.outcome)).toEqual(
      Array(5).fill('network_error')
    );
    expect((await query()).response.headers.get(SHED_HEADER)).toBe('breaker');
    expect(sent).toHaveLength(5);
  });
});

describe('deadlines and cancellation', () => {
  test('times out a call that hangs and counts it as a failure', async () => {
    const { replies, events, query } = setup({
      timeoutMs: 20,
      breaker: { failureThreshold: 1 },
    });
    replies.push(hang());

    await expect(query()).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(events[0]?.outcome).toBe('timeout');
    expect((await query()).response.headers.get(SHED_HEADER)).toBe('breaker');
  });

  test('a cancelled call is not a failure', async () => {
    const store = createMemoryUpstreamStore();
    const controller = new AbortController();
    const cancelled = setup({
      store,
      signal: controller.signal,
      breaker: { failureThreshold: 1 },
    });
    cancelled.replies.push(hang());

    const call = cancelled.query();
    controller.abort();
    await expect(call).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelled.events[0]?.outcome).toBe('cancelled');

    // With a threshold of 1, a counted cancel would have opened the breaker.
    // A fresh guard on the same store must still reach the API.
    const next = setup({ store, breaker: { failureThreshold: 1 } });
    expect((await next.query()).response.status).toBe(200);
    expect(next.sent).toHaveLength(1);
  });

  test('a cancelled probe frees the probe for the next request', async () => {
    const store = createMemoryUpstreamStore();
    const controller = new AbortController();
    const guardA = setup({ store, signal: controller.signal });
    const guardB = setup({ store });

    guardB.replies.push(...Array.from({ length: 5 }, () => reply(503)));
    for (let i = 0; i < 5; i++) await guardB.query();
    advance(5_000);

    // Guard A's call is the probe; cancel it while it hangs.
    guardA.replies.push(hang());
    const probe = guardA.query();
    controller.abort();
    await expect(probe).rejects.toMatchObject({ name: 'AbortError' });
    expect(guardA.events.at(-1)?.outcome).toBe('cancelled');

    // Without releasing the lease, this call would be shed until the lease
    // expired.
    const sentBefore = guardB.sent.length;
    guardB.replies.push(reply(200));
    const next = await guardB.query();
    expect(guardB.sent).toHaveLength(sentBefore + 1);
    expect(next.response.status).toBe(200);
  });

  test("keeps the request's own signal when it adds a deadline", async () => {
    const { replies, query } = setup({ timeoutMs: 10_000 });
    replies.push(hang());
    const controller = new AbortController();

    const call = query('proj1', { signal: controller.signal });
    controller.abort();
    await expect(call).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('keeps the request body when it adds a signal', async () => {
    const { sent, query } = setup({ timeoutMs: 10_000 });
    await query();
    expect(await sent[0]?.text()).toBe(JSON.stringify({ query: 'select 1;' }));
  });
});

describe('failures inside the guard', () => {
  const brokenStore: UpstreamStateStore = {
    get: () => Promise.reject(new Error('store down')),
    set: () => Promise.reject(new Error('store down')),
    increment: () => Promise.reject(new Error('store down')),
    acquire: () => Promise.reject(new Error('store down')),
    delete: () => Promise.reject(new Error('store down')),
  };

  test('fails open when the store throws', async () => {
    const { sent, replies, events, query } = setup({ store: brokenStore });
    replies.push(reply(503), reply(503));

    expect((await query()).response.status).toBe(503);
    expect((await query()).response.status).toBe(503);
    expect(sent).toHaveLength(2);
    expect(events[0]).toMatchObject({
      outcome: 'unavailable',
      storeError: true,
    });
  });

  test('fails open when the store throws during a network error', async () => {
    const { replies, events, query } = setup({ store: brokenStore });
    replies.push(new TypeError('fetch failed'));

    await expect(query()).rejects.toThrow('fetch failed');
    expect(events[0]).toMatchObject({
      outcome: 'network_error',
      storeError: true,
    });
  });

  test('hooks ignore calls they never saw', async () => {
    const onCall = vi.fn();
    const guard = createUpstreamGuard({
      store: createMemoryUpstreamStore(),
      principal: 'user-a',
      onCall,
    });
    const common = {
      request: new Request('https://api.test/v1/projects'),
      schemaPath: '/v1/projects',
      params: {},
      id: 'unknown',
      options: {} as never,
    };

    expect(
      await guard.onResponse!({ ...common, response: reply(503) } as never)
    ).toBeUndefined();
    expect(
      await guard.onError!({ ...common, error: new TypeError('x') } as never)
    ).toBeUndefined();
    expect(onCall).not.toHaveBeenCalled();
  });

  test('keeps the breaker working when the principal fails', async () => {
    const { sent, replies, events, query } = setup({
      principal: Promise.reject(new Error('no crypto')),
    });
    replies.push(...Array.from({ length: 5 }, () => reply(503)));
    for (let i = 0; i < 5; i++) await query();

    expect((await query()).response.headers.get(SHED_HEADER)).toBe('breaker');
    expect(sent).toHaveLength(5);
    expect(events[0]?.storeError).toBe(true);
  });

  test('ignores errors thrown by onCall', async () => {
    const { query } = setup({
      onCall: () => {
        throw new Error('telemetry down');
      },
    });
    expect((await query()).response.status).toBe(200);
  });

  test('ignores promises rejected by an async onCall', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const { query } = setup({
        onCall: async () => {
          throw new Error('telemetry down');
        },
      });
      expect((await query()).response.status).toBe(200);
      // Node reports unhandled rejections once the microtask queue drains.
      await new Promise((resolve) => setImmediate(resolve));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });

  test('does not wait for an async onCall', async () => {
    const { query } = setup({ onCall: () => new Promise<void>(() => {}) });
    expect((await query()).response.status).toBe(200);
  });

  test.each([
    [{ breaker: { failureThreshold: 0 } }, 'breaker.failureThreshold'],
    [{ breaker: { failureThreshold: 1.5 } }, 'breaker.failureThreshold'],
    [{ breaker: { windowMs: 0 } }, 'breaker.windowMs'],
    [{ breaker: { openMs: -1 } }, 'breaker.openMs'],
    [{ timeoutMs: 0 }, 'timeoutMs'],
  ])('rejects invalid options %j', (options, name) => {
    expect(() =>
      createUpstreamGuard({
        store: createMemoryUpstreamStore(),
        principal: 'user-a',
        ...options,
      })
    ).toThrow(name);
  });
});

describe('events', () => {
  test('carry the endpoint template, never refs or principals', async () => {
    const { events, query } = setup({ principal: 'secret-principal' });
    await query('proj-secret');

    expect(events[0]).toEqual({
      endpoint: QUERY,
      method: 'POST',
      outcome: 'ok',
      status: 200,
      durationMs: expect.any(Number),
    });
    expect(JSON.stringify(events)).not.toMatch(/proj-secret|secret-principal/);
  });
});

describe('hashPrincipal', () => {
  test('is stable, differs by token and hides the token', async () => {
    const first = await hashPrincipal('sbp_example_token');
    expect(first).toMatch(/^token:[0-9a-f]{64}$/);
    expect(first).toBe(await hashPrincipal('sbp_example_token'));
    expect(first).not.toBe(await hashPrincipal('sbp_other_token'));
    expect(first).not.toContain('sbp_example_token');
  });
});
