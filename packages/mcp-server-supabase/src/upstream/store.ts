/**
 * State the upstream guard keeps between requests.
 *
 * The hosted server builds a new server and platform for every request, so
 * this store must be created once per process (or be backed by a shared
 * database) and passed in. Every operation is async so a shared store, such as
 * Postgres or Redis, can implement the same interface.
 *
 * `increment` and `acquire` must be atomic: two instances reading, changing and
 * writing the same key would otherwise lose updates.
 */
export type UpstreamStateStore = {
  /** Returns the value stored under `key`, or `undefined` if missing or expired. */
  get(key: string): Promise<string | undefined>;

  /** Stores `value` under `key` for `ttlMs`, replacing any current value. */
  set(key: string, value: string, ttlMs: number): Promise<void>;

  /**
   * Adds one to the counter under `key` and returns the new count. A missing or
   * expired counter starts again at 1 and expires after `ttlMs`; an existing
   * counter keeps its expiry, so counts fall in a fixed window.
   */
  increment(key: string, ttlMs: number): Promise<number>;

  /**
   * Stores `key` for `ttlMs` only if it is missing or expired. Returns `true`
   * when this call stored it, so exactly one caller wins a lease.
   */
  acquire(key: string, ttlMs: number): Promise<boolean>;

  /** Removes `key` if present. */
  delete(key: string): Promise<void>;
};

export type MemoryUpstreamStoreOptions = {
  /**
   * Most keys kept at once. When full, the least recently used key is evicted,
   * which bounds memory however many tokens and projects the process sees.
   * Defaults to 10,000.
   */
  maxEntries?: number;
};

type Entry = { value: string; expiresAt: number };

/**
 * Creates an in-process store. Share one instance across every request in the
 * process; it is not shared across processes.
 */
export function createMemoryUpstreamStore(
  options: MemoryUpstreamStoreOptions = {}
): UpstreamStateStore {
  const { maxEntries = 10_000 } = options;
  if (!Number.isInteger(maxEntries) || maxEntries < 1) {
    throw new Error('maxEntries must be a positive integer');
  }

  // A Map iterates in insertion order, so re-inserting a key on use keeps the
  // least recently used key first.
  const entries = new Map<string, Entry>();

  function read(key: string): Entry | undefined {
    const entry = entries.get(key);
    if (!entry) {
      return undefined;
    }
    entries.delete(key);
    if (entry.expiresAt <= Date.now()) {
      return undefined;
    }
    entries.set(key, entry);
    return entry;
  }

  function write(key: string, value: string, ttlMs: number) {
    entries.delete(key);
    entries.set(key, { value, expiresAt: Date.now() + ttlMs });
    if (entries.size > maxEntries) {
      const oldest = entries.keys().next().value;
      if (oldest !== undefined) {
        entries.delete(oldest);
      }
    }
  }

  return {
    async get(key) {
      return read(key)?.value;
    },
    async set(key, value, ttlMs) {
      write(key, value, ttlMs);
    },
    async increment(key, ttlMs) {
      const entry = read(key);
      if (!entry) {
        write(key, '1', ttlMs);
        return 1;
      }
      const count = Number(entry.value) + 1;
      entry.value = String(count);
      return count;
    },
    async acquire(key, ttlMs) {
      if (read(key)) {
        return false;
      }
      write(key, '1', ttlMs);
      return true;
    },
    async delete(key) {
      entries.delete(key);
    },
  };
}
