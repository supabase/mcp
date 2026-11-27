import { describe, expect, test } from 'vitest';
import type { UpstreamStateStore } from '../src/upstream/store.js';

export type StoreContractSetup = {
  /** Returns a new, empty store. */
  create(): Promise<UpstreamStateStore> | UpstreamStateStore;
  /** Moves the store's clock forward by `ms`. */
  advance(ms: number): Promise<void> | void;
};

/**
 * The behavior every `UpstreamStateStore` must have. Run it once per
 * implementation so the guard can't tell stores apart.
 */
export function describeUpstreamStoreContract(
  name: string,
  setup: StoreContractSetup
) {
  describe(`${name} store contract`, () => {
    test('get returns undefined for a missing key', async () => {
      const store = await setup.create();
      expect(await store.get('missing')).toBeUndefined();
    });

    test('set stores a value and replaces an existing one', async () => {
      const store = await setup.create();
      await store.set('key', 'first', 1_000);
      expect(await store.get('key')).toBe('first');
      await store.set('key', 'second', 1_000);
      expect(await store.get('key')).toBe('second');
    });

    test('a value expires after its ttl', async () => {
      const store = await setup.create();
      await store.set('key', 'value', 1_000);
      await setup.advance(999);
      expect(await store.get('key')).toBe('value');
      await setup.advance(1);
      expect(await store.get('key')).toBeUndefined();
    });

    test('increment counts within a fixed window', async () => {
      const store = await setup.create();
      expect(await store.increment('count', 1_000)).toBe(1);
      await setup.advance(600);
      // An existing counter keeps its first expiry.
      expect(await store.increment('count', 1_000)).toBe(2);
      await setup.advance(400);
      expect(await store.increment('count', 1_000)).toBe(1);
    });

    test('concurrent increments lose no updates', async () => {
      const store = await setup.create();
      const counts = await Promise.all(
        Array.from({ length: 50 }, () => store.increment('count', 10_000))
      );
      expect([...counts].sort((a, b) => a - b)).toEqual(
        Array.from({ length: 50 }, (_, i) => i + 1)
      );
    });

    test('acquire has one winner until the lease expires', async () => {
      const store = await setup.create();
      expect(await store.acquire('lease', 1_000)).toBe(true);
      expect(await store.acquire('lease', 1_000)).toBe(false);
      await setup.advance(1_000);
      expect(await store.acquire('lease', 1_000)).toBe(true);
    });

    test('concurrent acquires have exactly one winner', async () => {
      const store = await setup.create();
      const results = await Promise.all(
        Array.from({ length: 20 }, () => store.acquire('lease', 10_000))
      );
      expect(results.filter(Boolean)).toHaveLength(1);
    });

    test('delete removes a key and ignores a missing one', async () => {
      const store = await setup.create();
      await store.set('key', 'value', 1_000);
      await store.delete('key');
      expect(await store.get('key')).toBeUndefined();
      await expect(store.delete('missing')).resolves.toBeUndefined();
    });
  });
}
