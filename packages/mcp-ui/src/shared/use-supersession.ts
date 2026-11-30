import { useEffect, useState } from 'react';
import { z } from 'zod';

/**
 * The one channel every view that retires its older copies talks on. Views
 * of other kinds and projects hear each other's messages and drop them.
 */
export const VIEWS_CHANNEL = 'supabase-mcp-views';

/**
 * What a view shows: its name, plus the project ref when it has one. Only
 * views with the same key retire each other.
 */
export type ViewKey = { view: string; project?: string };

/** What a view posts on the channel. */
export type ViewStamp = {
  /**
   * The view's key as `channelKey` makes it: the project ref, if any, is
   * hashed, so other scripts on the channel can't read which projects are
   * open.
   */
  key: ViewKey;
  /** When the server opened the view, by the server's clock. */
  at: number;
  /** Made at random once per view, to break ties on `at`. */
  id: string;
};

/**
 * How `theirs` compares with `mine`: a newer or an older view with the same
 * key, or `other` (a different key, or this view's own stamp). The later
 * `at` is newer; on a tie, the larger `id`.
 */
export function compareStamps(
  mine: ViewStamp,
  theirs: ViewStamp
): 'newer' | 'older' | 'other' {
  if (
    theirs.key.view !== mine.key.view ||
    theirs.key.project !== mine.key.project
  ) {
    return 'other';
  }
  if (theirs.at !== mine.at) return theirs.at > mine.at ? 'newer' : 'older';
  if (theirs.id === mine.id) return 'other';
  return theirs.id > mine.id ? 'newer' : 'older';
}

/**
 * What a stamp on the channel must look like. Unknown fields are dropped. `at`
 * must be finite (`z.number()` refuses NaN and Infinity): an infinite one
 * would retire every other view with its key.
 */
const stampSchema = z.object({
  key: z.object({ view: z.string(), project: z.string().optional() }),
  at: z.number(),
  id: z.string(),
}) satisfies z.ZodType<ViewStamp>;

/**
 * A stamp from the channel, or undefined for anything else. Any view, of
 * any version, can post there, so nothing is taken on trust.
 */
export function readStamp(data: unknown): ViewStamp | undefined {
  const parsed = stampSchema.safeParse(data);
  return parsed.success ? parsed.data : undefined;
}

/**
 * `key` as it goes on the channel: the project ref replaced by its SHA-256,
 * hex-encoded. Undefined where the browser has no `crypto.subtle` or the
 * digest fails: the raw ref must never go on the channel, so the view then
 * takes no part.
 */
export async function channelKey(key: ViewKey): Promise<ViewKey | undefined> {
  if (key.project === undefined) return { view: key.view };
  try {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(key.project)
    );
    const project = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('');
    return { view: key.view, project };
  } catch {
    return undefined;
  }
}

/** Random, and needs no secure context (unlike `crypto.randomUUID`). */
const newViewId = () =>
  Array.from(crypto.getRandomValues(new Uint32Array(2)), (part) =>
    part.toString(36)
  ).join('-');

/**
 * Runs `fn` and ignores a throw. A sandboxed view may not be allowed to use
 * the channel, and that is no reason to lose the view.
 */
function ignoreThrow(fn: () => void) {
  try {
    fn();
  } catch {
    // The view carries on without the channel.
  }
}

/**
 * Whether a newer view with the same key has opened, so this one should
 * retire. Each tool call mounts a new view, and the older ones stay live
 * further up the chat.
 *
 * Once it has its stamp (`at`, from the tool result), the view posts it on
 * `VIEWS_CHANNEL`. A view that hears an older stamp with its key answers
 * with its own, so an older view that mounts late (as when a saved chat is
 * reopened) still learns it is old. A view that hears a newer stamp with its
 * key retires, for good.
 *
 * The project ref is hashed first (see `channelKey`), and the channel opens
 * only once the hash is ready. Without a stamp, where the browser has no
 * `BroadcastChannel` or `crypto.subtle`, or will not let the view use them,
 * the view takes no part and never retires. A channel that opens but then
 * fails to post still listens, and still answers if it can.
 */
export function useSupersession(key: ViewKey, at: number | undefined) {
  const [id] = useState(newViewId);
  const [retired, setRetired] = useState(false);
  const { view, project } = key;

  useEffect(() => {
    if (at === undefined || typeof BroadcastChannel === 'undefined') return;
    // Unmounted (or the key changed) before the hash was ready: open nothing.
    let stopped = false;
    let channel: BroadcastChannel | undefined;

    function join(key: ViewKey, at: number) {
      const mine: ViewStamp = { key, at, id };
      let opened: BroadcastChannel;
      try {
        opened = new BroadcastChannel(VIEWS_CHANNEL);
      } catch {
        return;
      }
      channel = opened;
      opened.onmessage = ({ data }: MessageEvent) => {
        const theirs = readStamp(data);
        if (!theirs) return;
        switch (compareStamps(mine, theirs)) {
          case 'newer':
            setRetired(true);
            break;
          case 'older':
            // A retired view still answers: it is newer than the one asking.
            ignoreThrow(() => opened.postMessage(mine));
            break;
        }
      };
      ignoreThrow(() => opened.postMessage(mine));
    }

    void channelKey(project === undefined ? { view } : { view, project }).then(
      (key) => {
        if (key && !stopped) join(key, at);
      }
    );
    return () => {
      stopped = true;
      const open = channel;
      if (open) ignoreThrow(() => open.close());
    };
  }, [view, project, at, id]);

  return retired;
}
