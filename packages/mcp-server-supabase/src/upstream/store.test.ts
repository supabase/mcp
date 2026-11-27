import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { describeUpstreamStoreContract } from '../../test/upstream-store-contract.js';
import { createMemoryUpstreamStore } from './store.js';

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describeUpstreamStoreContract('memory', {
  create: () => createMemoryUpstreamStore(),
  advance: (ms) => {
    vi.advanceTimersByTime(ms);
  },
});

describe('memory store limits', () => {
  test('evicts the least recently used key when full', async () => {
    const store = createMemoryUpstreamStore({ maxEntries: 2 });
    await store.set('a', '1', 10_000);
    await store.set('b', '2', 10_000);
    // Reading `a` makes `b` the least recently used key.
    expect(await store.get('a')).toBe('1');
    await store.set('c', '3', 10_000);

    expect(await store.get('a')).toBe('1');
    expect(await store.get('b')).toBeUndefined();
    expect(await store.get('c')).toBe('3');
  });

  test('increment counts as a use', async () => {
    const store = createMemoryUpstreamStore({ maxEntries: 2 });
    await store.increment('count', 10_000);
    await store.acquire('lease', 10_000);
    // Touching `count` again makes `lease` the least recently used key.
    await store.increment('count', 10_000);
    await store.set('new', 'value', 10_000);

    // Read with `get`, which never writes, so the checks can't evict anything.
    expect(await store.get('lease')).toBeUndefined();
    expect(await store.get('count')).toBe('2');
    expect(await store.get('new')).toBe('value');
  });

  test.each([0, -1, 1.5, Number.NaN])('rejects maxEntries %s', (maxEntries) => {
    expect(() => createMemoryUpstreamStore({ maxEntries })).toThrow(
      'maxEntries must be a positive integer'
    );
  });
});
