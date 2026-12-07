import { once } from 'node:events';
import { createServer } from 'node:http';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { createSupabaseApiPlatform } from './api-platform.js';
import { ResultTooLargeError } from './types.js';

function createTrackedStream(
  chunks: string[],
  events: { pulls: number; cancelled: boolean }
) {
  const encoder = new TextEncoder();
  let index = 0;

  return new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        events.pulls += 1;
        if (index < chunks.length) {
          controller.enqueue(encoder.encode(chunks[index++]!));
          return;
        }
        controller.close();
      },
      cancel() {
        events.cancelled = true;
      },
    },
    { highWaterMark: 0 }
  );
}

describe('createSupabaseApiPlatform bounded streaming', () => {
  afterEach(() => vi.restoreAllMocks());

  test('executeSql parses streamed JSON within max_result_bytes', async () => {
    const events = { pulls: 0, cancelled: false };
    const payload = ['[{"id":1},', '{"id":2}]'];
    const totalBytes = payload.reduce((sum, part) => sum + part.length, 0);

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(createTrackedStream(payload, events), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const platform = createSupabaseApiPlatform({ accessToken: 'tok' });
    const rows = await platform.database!.executeSql('proj-1', {
      query: 'select 1',
      max_result_bytes: totalBytes,
    });

    expect(rows).toEqual([{ id: 1 }, { id: 2 }]);
    expect(events.cancelled).toBe(false);
  });

  test('executeSql short-circuits on Content-Length without pulling body chunks', async () => {
    const events = { pulls: 0, cancelled: false };

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(createTrackedStream(['[{"a":1}]'], events), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': '500',
        },
      })
    );

    const platform = createSupabaseApiPlatform({ accessToken: 'tok' });
    const error = await platform
      .database!.executeSql('proj-1', {
        query: 'select 1',
        max_result_bytes: 100,
      })
      .catch((err) => err);

    expect(error).toBeInstanceOf(ResultTooLargeError);
    expect(error.name).toBe('ResultTooLargeError');
    expect(events.cancelled).toBe(true);
    expect(events.pulls).toBe(0);
  });

  test('executeSql cancels chunked stream immediately when byte limit is exceeded', async () => {
    const events = { pulls: 0, cancelled: false };
    const chunks = [
      '[{"a":"1234567890"}',
      ',"trailing-never-read-1"',
      ',"trailing-never-read-2"]',
    ];

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(createTrackedStream(chunks, events), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const platform = createSupabaseApiPlatform({ accessToken: 'tok' });
    const error = await platform
      .database!.executeSql('proj-1', {
        query: 'select 1',
        max_result_bytes: 20,
      })
      .catch((err) => err);

    expect(error).toBeInstanceOf(ResultTooLargeError);
    expect(events.cancelled).toBe(true);
    expect(events.pulls).toBe(2);
  });

  test('executeSql preserves project-scoped error handling when max_result_bytes is set', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ message: 'Forbidden' }, { status: 403 })
    );

    const platform = createSupabaseApiPlatform({ accessToken: 'tok' });

    await expect(
      platform.database!.executeSql('proj-1', {
        query: 'select 1',
        max_result_bytes: 10,
      })
    ).rejects.toThrow("Access to project 'proj-1' was denied");
  });

  test('queryLogs parses streamed JSON within max_result_bytes', async () => {
    const events = { pulls: 0, cancelled: false };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(createTrackedStream(['{"result":[{"id":"1"}]}'], events), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const platform = createSupabaseApiPlatform({ accessToken: 'tok' });
    const res = await platform.debugging!.queryLogs!('proj-1', {
      sql: 'select id from logs',
      max_result_bytes: 1024,
    });

    expect(res).toEqual({ result: [{ id: '1' }] });
    expect(events.cancelled).toBe(false);
  });

  test('queryLogs cancels chunked stream and throws ResultTooLargeError over limit', async () => {
    const events = { pulls: 0, cancelled: false };
    const chunks = [
      '{"result":[',
      '{"id":"1234567890"}',
      ',{"id":"never-read"}]}',
    ];

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(createTrackedStream(chunks, events), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const platform = createSupabaseApiPlatform({ accessToken: 'tok' });
    const error = await platform.debugging!.queryLogs!('proj-1', {
      sql: 'select id from logs',
      max_result_bytes: 20,
    }).catch((err) => err);

    expect(error).toBeInstanceOf(ResultTooLargeError);
    expect(events.cancelled).toBe(true);
    expect(events.pulls).toBe(2);
  });

  test('queryLogs preserves 401 guidance when max_result_bytes is set', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      Response.json({ message: 'Unauthorized' }, { status: 401 })
    );

    const platform = createSupabaseApiPlatform({ accessToken: 'tok' });

    await expect(
      platform.debugging!.queryLogs!('proj-1', {
        sql: 'select id from logs',
        max_result_bytes: 10,
      })
    ).rejects.toThrow('Unauthorized.');
  });

  test('executeSql decodes multi-byte UTF-8 sequences split across chunks', async () => {
    const fullBytes = new TextEncoder().encode('[{"emoji":"🚀"}]');
    const splitIndex = fullBytes.indexOf(0xf0) + 2;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(fullBytes.slice(0, splitIndex));
        controller.enqueue(fullBytes.slice(splitIndex));
        controller.close();
      },
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    const platform = createSupabaseApiPlatform({ accessToken: 'tok' });
    const rows = await platform.database!.executeSql('proj-1', {
      query: 'select 1',
      max_result_bytes: fullBytes.byteLength,
    });

    expect(rows).toEqual([{ emoji: '🚀' }]);
  });

  test('executeSql skips uncompressed Content-Length pre-check when Content-Encoding is set', async () => {
    const events = { pulls: 0, cancelled: false };
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(createTrackedStream(['[{"ok":true}]'], events), {
        status: 200,
        headers: {
          'Content-Type': 'application/json',
          'Content-Encoding': 'gzip',
          'Content-Length': '9999',
        },
      })
    );

    const platform = createSupabaseApiPlatform({ accessToken: 'tok' });
    const rows = await platform.database!.executeSql('proj-1', {
      query: 'select 1',
      max_result_bytes: 64,
    });

    expect(rows).toEqual([{ ok: true }]);
    expect(events.cancelled).toBe(false);
  });

  test('executeSql aborts a real HTTP socket mid-stream when chunks exceed max_result_bytes', async () => {
    let closedEarly = false;
    let chunksWritten = 0;
    let timer: ReturnType<typeof setInterval> | undefined;
    let resolveClosed!: () => void;
    const requestClosed = new Promise<void>((resolve) => {
      resolveClosed = resolve;
    });

    const server = createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.write('[');
      timer = setInterval(() => {
        if (res.destroyed) {
          clearInterval(timer);
          return;
        }
        chunksWritten += 1;
        res.write(`"${'x'.repeat(20_000)}",`);
      }, 5);
      req.on('close', () => {
        closedEarly = !res.writableEnded;
        clearInterval(timer);
        resolveClosed();
      });
    });

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') {
      throw new Error('expected TCP address');
    }

    try {
      const platform = createSupabaseApiPlatform({
        accessToken: 'tok',
        apiUrl: `http://127.0.0.1:${address.port}`,
      });

      const error = await platform
        .database!.executeSql('proj-1', {
          query: 'select 1',
          max_result_bytes: 30_000,
        })
        .catch((err) => err);

      await requestClosed;

      expect(error).toBeInstanceOf(ResultTooLargeError);
      expect(closedEarly).toBe(true);
      expect(chunksWritten).toBeGreaterThanOrEqual(2);
      expect(chunksWritten).toBeLessThan(10);
    } finally {
      clearInterval(timer);
      server.close();
      server.closeAllConnections();
      await once(server, 'close');
    }
  });
});
