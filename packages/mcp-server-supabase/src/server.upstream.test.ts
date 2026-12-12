import { ACCESS_TOKEN, API_URL, createProjectFixture } from '../test/mocks.js';
import { createServerHarness } from '../test/server-harness.js';
import { createSupabaseApiPlatform } from './platform/api-platform.js';
import type { UpstreamCallEvent } from './upstream/guard.js';
import { createMemoryUpstreamStore } from './upstream/store.js';
import { HttpResponse, http } from 'msw';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const harness = createServerHarness();

beforeEach(() => harness.reset());
afterEach(async () => {
  vi.useRealTimers();
  await harness.close();
});

type UpstreamOption = NonNullable<
  Parameters<typeof createSupabaseApiPlatform>[0]['upstream']
>;

/** Each call models one request to a stateless hosted server. */
async function setupInstance(upstream?: UpstreamOption) {
  return harness.setup({
    platform: createSupabaseApiPlatform({
      apiUrl: API_URL,
      accessToken: ACCESS_TOKEN,
      ...(upstream && { upstream }),
    }),
  });
}

const sqlArgs = (projectId: string) => ({
  project_id: projectId,
  query: 'select 1',
});

const rateLimitedMessage = (detail: string, seconds: number) =>
  `Supabase API rate limit reached (HTTP 429: ${detail}). Retry after ${seconds} seconds, not immediately or in a loop.`;

const unavailableMessage = (detail: string, wait = 'a short wait') =>
  `Supabase API is temporarily unavailable (HTTP 503: ${detail}). This is not caused by your input. Retry once after ${wait}, and tell the user if it keeps failing.`;

// execute_sql on a read-write server may write, so a 503 that reached the API
// says to check before resending.
const unavailableWriteMessage = (detail: string) =>
  `Supabase API is temporarily unavailable (HTTP 503: ${detail}). This is not caused by your input. The request may still have taken effect, so check the current state before sending it again. If it did not, retry once after a short wait, and tell the user if it keeps failing.`;

const QUERY_PATH = '/v1/projects/:projectId/database/query';

describe('upstream guard', () => {
  test('a 429 seen by one request is remembered by the next', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = createMemoryUpstreamStore();
    const { project } = await createProjectFixture();
    let count = 0;
    harness.mockServer?.use(
      http.post(`${API_URL}${QUERY_PATH}`, () => {
        count++;
        return count === 1
          ? HttpResponse.json(
              { message: 'Too many requests' },
              { status: 429, headers: { 'X-RateLimit-Reset': '30' } }
            )
          : HttpResponse.json([]);
      })
    );

    const a = await setupInstance({ store });
    await expect(
      a.callTool({ name: 'execute_sql', arguments: sqlArgs(project.id) })
    ).rejects.toThrow(rateLimitedMessage('Too many requests', 30));

    const b = await setupInstance({ store });
    await expect(
      b.callTool({ name: 'execute_sql', arguments: sqlArgs(project.id) })
    ).rejects.toThrow(
      rateLimitedMessage('request not sent, the limit is still in effect', 30)
    );
    expect(count).toBe(1);

    vi.setSystemTime(Date.now() + 30_000);
    const c = await setupInstance({ store });
    await expect(
      c.callTool({ name: 'execute_sql', arguments: sqlArgs(project.id) })
    ).resolves.toBeDefined();
    expect(count).toBe(2);
  });

  test('a breaker opened by failures in earlier requests sheds later ones', async () => {
    // Pin the clock: the shed message prints the seconds left in the breaker.
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = createMemoryUpstreamStore();
    const { project } = await createProjectFixture();
    const { project: other } = await createProjectFixture();
    let count = 0;
    harness.mockServer?.use(
      http.post(`${API_URL}${QUERY_PATH}`, () => {
        count++;
        return HttpResponse.json(
          { message: 'Service unavailable' },
          { status: 503 }
        );
      })
    );

    for (let i = 0; i < 5; i++) {
      const { callTool } = await setupInstance({ store });
      await expect(
        callTool({ name: 'execute_sql', arguments: sqlArgs(project.id) })
      ).rejects.toThrow(unavailableWriteMessage('Service unavailable'));
    }
    expect(count).toBe(5);

    const sixth = await setupInstance({ store });
    await expect(
      sixth.callTool({ name: 'execute_sql', arguments: sqlArgs(project.id) })
    ).rejects.toThrow(
      // The guard's Retry-After becomes the wait the agent is told, and since
      // the request was never sent, a plain retry is safe.
      unavailableMessage(
        'request not sent, recent calls to this endpoint failed',
        '5 seconds'
      )
    );
    expect(count).toBe(5);

    const another = await setupInstance({ store });
    await expect(
      another.callTool({ name: 'execute_sql', arguments: sqlArgs(other.id) })
    ).rejects.toThrow(unavailableWriteMessage('Service unavailable'));
    expect(count).toBe(6);
  });

  test('without the upstream option nothing is remembered', async () => {
    const { project } = await createProjectFixture();
    let count = 0;
    harness.mockServer?.use(
      http.post(`${API_URL}${QUERY_PATH}`, () => {
        count++;
        return HttpResponse.json(
          { message: 'Too many requests' },
          { status: 429, headers: { 'X-RateLimit-Reset': '30' } }
        );
      })
    );

    for (let i = 0; i < 2; i++) {
      const { callTool } = await setupInstance();
      await expect(
        callTool({ name: 'execute_sql', arguments: sqlArgs(project.id) })
      ).rejects.toThrow(rateLimitedMessage('Too many requests', 30));
    }
    expect(count).toBe(2);
  });

  test('v2 endpoints are guarded too', async () => {
    // Pin the clock: the shed message prints the seconds left in the limit.
    vi.useFakeTimers({ toFake: ['Date'] });
    const store = createMemoryUpstreamStore();
    let count = 0;
    harness.mockServer?.use(
      http.post(`${API_URL}/v2/projects/:projectId/advisors/run`, () => {
        count++;
        return HttpResponse.json(
          { error: { code: 'rate_limited', message: 'Too many requests' } },
          { status: 429, headers: { 'X-RateLimit-Reset': '10' } }
        );
      })
    );
    const args = { project_id: 'test-project', type: 'health' };

    const first = await setupInstance({ store });
    await expect(
      first.callTool({ name: 'get_advisors', arguments: args })
    ).rejects.toThrow(rateLimitedMessage('Too many requests', 10));

    const second = await setupInstance({ store });
    await expect(
      second.callTool({ name: 'get_advisors', arguments: args })
    ).rejects.toThrow(
      rateLimitedMessage('request not sent, the limit is still in effect', 10)
    );
    expect(count).toBe(1);
  });

  test('onCall reports each upstream call without identifiers', async () => {
    const store = createMemoryUpstreamStore();
    const { project } = await createProjectFixture();
    const events: UpstreamCallEvent[] = [];
    harness.mockServer?.use(
      http.post(`${API_URL}${QUERY_PATH}`, () =>
        HttpResponse.json(
          { message: 'Too many requests' },
          { status: 429, headers: { 'X-RateLimit-Reset': '30' } }
        )
      )
    );
    const upstream = {
      store,
      onCall: (event: UpstreamCallEvent) => events.push(event),
    };

    for (let i = 0; i < 2; i++) {
      const { callTool } = await setupInstance(upstream);
      await expect(
        callTool({ name: 'execute_sql', arguments: sqlArgs(project.id) })
      ).rejects.toThrow();
    }

    const endpoint = '/v1/projects/{ref}/database/query';
    expect(events.filter((event) => event.endpoint === endpoint)).toEqual([
      {
        endpoint,
        method: 'POST',
        outcome: 'rate_limited',
        status: 429,
        durationMs: expect.any(Number),
      },
      {
        endpoint,
        method: 'POST',
        outcome: 'shed_rate_limit',
        status: 429,
        durationMs: expect.any(Number),
      },
    ]);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(project.id);
    expect(serialized).not.toContain(ACCESS_TOKEN);
  });
});
