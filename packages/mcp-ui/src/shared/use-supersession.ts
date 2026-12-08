import { useEffect, useRef, useState } from 'react';
import { z } from 'zod';

/**
 * The start of every views channel's name. Each key has its own channel,
 * named by its hash (see `viewsChannelName`), so views only hear views with
 * their key, and only a party that knows the key can join.
 */
export const VIEWS_CHANNEL_PREFIX = 'supabase-mcp-views:';

/**
 * What a view shows: its name, plus the project ref when it has one, and the
 * conversation it is in when the host says (`scope`). Only views with the
 * same key retire each other.
 */
export type ViewKey = { view: string; project?: string; scope?: string };

/**
 * What a view posts on its channel. The channel is the key, so the stamp
 * carries none.
 */
export type ViewStamp = {
  /** When the server opened the view, by the server's clock. */
  at: number;
  /** Made at random once per view, to break ties on `at`. */
  id: string;
};

/**
 * How `theirs` compares with `mine`, both on the same channel: a newer or an
 * older view, or `other` (this view's own stamp). The later `at` is newer; on
 * a tie, the larger `id`.
 */
export function compareStamps(
  mine: ViewStamp,
  theirs: ViewStamp
): 'newer' | 'older' | 'other' {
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
 * The name of `key`'s channel: `VIEWS_CHANNEL_PREFIX` and the SHA-256,
 * hex-encoded, of `[view, project, scope]` as JSON (a missing part as
 * `null`). Undefined where the browser has no `crypto.subtle` or the digest
 * fails: the raw ref and scope must never reach the channel, so the view
 * then takes no part.
 */
export async function viewsChannelName(
  key: ViewKey
): Promise<string | undefined> {
  const { view, project, scope } = key;
  try {
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(
        JSON.stringify([view, project ?? null, scope ?? null])
      )
    );
    const hash = Array.from(new Uint8Array(digest), (byte) =>
      byte.toString(16).padStart(2, '0')
    ).join('');
    return `${VIEWS_CHANNEL_PREFIX}${hash}`;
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

export type SupersessionOptions = {
  /** Which views retire each other: only those with the same key. */
  key: ViewKey;
  /**
   * When the server opened this view (its stamp's `at`). Until it is known,
   * the view takes no part.
   */
  at: number | undefined;
  /**
   * Called once, when the view hears that a newer view with its key has
   * opened: the view should retire, for good.
   */
  onSuperseded: () => void;
};

/**
 * Tells the view when a newer view with the same key has opened, so it can
 * retire. Each tool call mounts a new view, and the older ones stay live
 * further up the chat.
 *
 * Once it has its stamp (`at`, from the tool result), the view posts it on
 * its key's channel (see `viewsChannelName`). A view that hears an older
 * stamp answers with its own, so an older view that mounts late (as when a
 * saved chat is reopened) still learns it is old. A view that hears a newer
 * stamp is superseded.
 *
 * The scope keeps views in different conversations, where the host gives
 * one, apart. The channel opens only once its name is hashed. Without a stamp,
 * where the browser has no `BroadcastChannel` or `crypto.subtle`, or will not
 * let the view use them, the view takes no part and is never superseded. A
 * channel that opens but then fails to post still listens, and still answers
 * if it can.
 */
export function useSupersession({
  key,
  at,
  onSuperseded,
}: SupersessionOptions) {
  const [id] = useState(newViewId);
  const { view, project, scope } = key;

  // The latest render's callback, without joining the channel again.
  const latestOnSuperseded = useRef(onSuperseded);
  useEffect(() => {
    latestOnSuperseded.current = onSuperseded;
  });
  const superseded = useRef(false);

  useEffect(() => {
    if (at === undefined || typeof BroadcastChannel === 'undefined') return;
    // Unmounted (or the key changed) before the hash was ready: open nothing.
    let stopped = false;
    let channel: BroadcastChannel | undefined;

    function join(name: string, at: number) {
      const mine: ViewStamp = { at, id };
      let opened: BroadcastChannel;
      try {
        opened = new BroadcastChannel(name);
      } catch {
        return;
      }
      channel = opened;
      opened.onmessage = ({ data }: MessageEvent) => {
        const theirs = readStamp(data);
        if (!theirs) return;
        switch (compareStamps(mine, theirs)) {
          case 'newer':
            if (superseded.current) break;
            superseded.current = true;
            latestOnSuperseded.current();
            break;
          case 'older':
            // A superseded view still answers: it is newer than the one
            // asking.
            ignoreThrow(() => opened.postMessage(mine));
            break;
        }
      };
      ignoreThrow(() => opened.postMessage(mine));
    }

    void viewsChannelName({ view, project, scope }).then((name) => {
      if (name && !stopped) join(name, at);
    });
    return () => {
      stopped = true;
      const open = channel;
      if (open) ignoreThrow(() => open.close());
    };
  }, [view, project, scope, at, id]);
}
