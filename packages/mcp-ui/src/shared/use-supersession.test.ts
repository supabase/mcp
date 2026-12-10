import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeBroadcastChannel } from '../../test/fake-broadcast-channel';
import {
  compareStamps,
  readStamp,
  useSupersession,
  type ViewKey,
  VIEWS_CHANNEL_PREFIX,
  type ViewStamp,
  viewsChannelName,
} from './use-supersession';

const ISSUES: ViewKey = { view: 'show-issues', project: 'abc' };

const stamp = (at: number, id = 'b'): ViewStamp => ({ at, id });

describe('compareStamps', () => {
  it('finds a later stamp newer, an earlier one older', () => {
    expect(compareStamps(stamp(1), stamp(2))).toBe('newer');
    expect(compareStamps(stamp(2), stamp(1))).toBe('older');
  });

  it('breaks a tie on the time by id', () => {
    expect(compareStamps(stamp(1, 'b'), stamp(1, 'c'))).toBe('newer');
    expect(compareStamps(stamp(1, 'b'), stamp(1, 'a'))).toBe('older');
  });

  it('ignores its own stamp', () => {
    expect(compareStamps(stamp(1, 'b'), stamp(1, 'b'))).toBe('other');
  });
});

describe('readStamp', () => {
  it('reads a stamp', () => {
    expect(readStamp(stamp(1))).toEqual(stamp(1));
  });

  it('ignores fields it does not know', () => {
    expect(readStamp({ ...stamp(1), key: ISSUES })).toEqual(stamp(1));
  });

  it('drops anything else', () => {
    for (const data of [
      null,
      'hello',
      { at: '1', id: 'a' },
      { at: 1 },
      { id: 'a' },
      { at: 1, id: 2 },
      { at: Number.NaN, id: 'a' },
      { at: Number.POSITIVE_INFINITY, id: 'a' },
      { at: Number.NEGATIVE_INFINITY, id: 'a' },
    ]) {
      expect(readStamp(data)).toBeUndefined();
    }
  });
});

/** SHA-256 of `["show-issues","abc",null]`, hex-encoded. */
const ISSUES_CHANNEL = `${VIEWS_CHANNEL_PREFIX}d1782a58e340a6130fbc593e30033f9a217ddcc35e383a1fd3c14b5ab97722ce`;

describe('viewsChannelName', () => {
  it('names the channel by the hash of the view, project and scope', async () => {
    await expect(viewsChannelName(ISSUES)).resolves.toBe(ISSUES_CHANNEL);
  });

  it('gives each key its own name, and the same key the same name', async () => {
    const names = await Promise.all(
      [
        ISSUES,
        { view: 'show-logs', project: 'abc' },
        { view: 'show-issues', project: 'xyz' },
        { view: 'show-issues' },
        { ...ISSUES, scope: 'conv-1' },
        { ...ISSUES, scope: 'conv-2' },
        // A ref and scope can't be shifted to give the same name.
        { view: 'show-issues', project: 'ab', scope: 'cconv-1' },
        { view: 'show-issues', project: 'abc', scope: 'conv-1' },
      ].map(viewsChannelName)
    );
    expect(new Set(names.slice(0, 7)).size).toBe(7);
    expect(names[7]).toBe(names[4]);
    for (const name of names) {
      expect(name).toMatch(/^supabase-mcp-views:[0-9a-f]{64}$/);
    }
  });

  it('gives no name where the browser has no crypto.subtle', async () => {
    vi.stubGlobal('crypto', {});
    await expect(viewsChannelName(ISSUES)).resolves.toBeUndefined();
    vi.unstubAllGlobals();
  });
});

describe('useSupersession', () => {
  // The digests the views started, so `settle` can wait for them.
  let digests: Promise<unknown>[] = [];
  beforeEach(() => {
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
    digests = [];
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    vi.spyOn(crypto.subtle, 'digest').mockImplementation((...args) => {
      const hashing = digest(...args);
      digests.push(hashing);
      return hashing;
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    FakeBroadcastChannel.reset();
  });

  /** Lets the views hash their keys, and their messages and answers arrive. */
  const settle = () =>
    act(async () => {
      await Promise.all(digests);
      await new Promise((resolve) => setTimeout(resolve));
    });

  /** A view stamped `at`; `superseded` is how many times it was told. */
  function mount(at: number | undefined, key: ViewKey = ISSUES) {
    const onSuperseded = vi.fn();
    const hook = renderHook(() => useSupersession({ key, at, onSuperseded }));
    return { ...hook, superseded: () => onSuperseded.mock.calls.length };
  }

  it('retires an older view when a newer one opens', async () => {
    const older = mount(1);
    await settle();
    expect(older.superseded()).toBe(0);

    const newer = mount(2);
    await settle();
    expect(older.superseded()).toBe(1);
    expect(newer.superseded()).toBe(0);
  });

  it('retires an older view that mounts late, once the newer one answers', async () => {
    const newer = mount(2);
    await settle();
    const older = mount(1);
    await settle();

    expect(older.superseded()).toBe(1);
    expect(newer.superseded()).toBe(0);
  });

  it('ignores views of another project or another kind, on their own channels', async () => {
    const older = mount(1);
    mount(2, { view: 'show-issues', project: 'xyz' });
    mount(3, { view: 'show-logs', project: 'abc' });
    await settle();

    expect(older.superseded()).toBe(0);
    const names = [...FakeBroadcastChannel.open].map(({ name }) => name);
    expect(new Set(names).size).toBe(3);
  });

  it('retires exactly one of two views opened at the same time', async () => {
    const first = mount(1);
    const second = mount(1);
    await settle();

    expect([first.superseded(), second.superseded()].sort()).toEqual([0, 1]);
  });

  it('takes no part without a stamp', async () => {
    const unstamped = mount(undefined);
    await settle();
    expect(FakeBroadcastChannel.open.size).toBe(0);

    mount(2);
    await settle();
    expect(unstamped.superseded()).toBe(0);
  });

  it('takes no part where the browser has no BroadcastChannel', async () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    const view = mount(1);
    await settle();
    expect(view.superseded()).toBe(0);
  });

  it('takes no part where the channel cannot be opened', async () => {
    vi.stubGlobal(
      'BroadcastChannel',
      class {
        constructor() {
          throw new DOMException('Not allowed.', 'SecurityError');
        }
      }
    );
    const view = mount(1);
    await settle();
    expect(view.superseded()).toBe(0);
    view.unmount();
  });

  it('keeps listening when its first post fails', async () => {
    vi.stubGlobal(
      'BroadcastChannel',
      class extends FakeBroadcastChannel {
        override postMessage(): void {
          throw new DOMException('Not allowed.', 'SecurityError');
        }
      }
    );
    const view = mount(1);
    await settle();
    expect(view.superseded()).toBe(0);

    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
    mount(2);
    await settle();
    expect(view.superseded()).toBe(1);
  });

  it('carries on when its answer fails to post', async () => {
    const newer = mount(2);
    await settle();
    const [channel] = FakeBroadcastChannel.open;
    const post = vi.fn(() => {
      throw new DOMException('Not allowed.', 'SecurityError');
    });
    if (channel) channel.postMessage = post;

    mount(1);
    await settle();
    expect(post).toHaveBeenCalledOnce();
    expect(newer.superseded()).toBe(0);
  });

  it('carries on when closing the channel fails', async () => {
    const view = mount(1);
    await settle();
    const [channel] = FakeBroadcastChannel.open;
    const close = vi.fn(() => {
      throw new DOMException('Not allowed.', 'SecurityError');
    });
    if (channel) channel.close = close;

    expect(() => view.unmount()).not.toThrow();
    expect(close).toHaveBeenCalledOnce();
  });

  it("posts its stamp on its key's channel once it has one, and closes the channel on unmount", async () => {
    const view = mount(5);
    await settle();
    const [channel] = FakeBroadcastChannel.open;
    expect(channel?.name).toBe(ISSUES_CHANNEL);
    expect(channel?.posted).toEqual([{ at: 5, id: expect.any(String) }]);

    view.unmount();
    expect(FakeBroadcastChannel.open.size).toBe(0);
  });

  it('never puts the raw project ref on the channel', async () => {
    const ref = 'abcdefghijklmnopqrst';
    const key = { view: 'show-issues', project: ref };
    const older = mount(1, key);
    await settle();
    mount(2, key);
    await settle();
    expect(older.superseded()).toBe(1);

    const channels = [...FakeBroadcastChannel.open];
    expect(channels).toHaveLength(2);
    for (const channel of channels) {
      expect(channel.name).not.toContain(ref);
      expect(channel.posted.length).toBeGreaterThan(0);
      expect(JSON.stringify(channel.posted)).not.toContain(ref);
    }
  });

  describe('with a conversation scope', () => {
    const inConversation = (scope?: string): ViewKey => ({ ...ISSUES, scope });

    it('retires an older view of the project in the same conversation, on one channel', async () => {
      const older = mount(1, inConversation('conv-1'));
      await settle();
      mount(2, inConversation('conv-1'));
      await settle();
      expect(older.superseded()).toBe(1);
      const names = [...FakeBroadcastChannel.open].map(({ name }) => name);
      expect(names).toHaveLength(2);
      expect(names[0]).toBe(names[1]);
    });

    it('ignores a view of the project in another conversation, or with none, on other channels', async () => {
      const older = mount(1, inConversation('conv-1'));
      await settle();
      mount(2, inConversation('conv-2'));
      mount(3, inConversation());
      await settle();
      expect(older.superseded()).toBe(0);
      const names = [...FakeBroadcastChannel.open].map(({ name }) => name);
      expect(new Set(names).size).toBe(3);
    });

    it('never puts the raw ref or scope on the channel', async () => {
      const ref = 'abcdefghijklmnopqrst';
      const scope = 'v1/conversation-123';
      const key = { view: 'show-issues', project: ref, scope };
      mount(1, key);
      await settle();
      mount(2, key);
      await settle();
      const channels = [...FakeBroadcastChannel.open];
      expect(channels).toHaveLength(2);
      for (const channel of channels) {
        expect(channel.posted.length).toBeGreaterThan(0);
        for (const text of [channel.name, JSON.stringify(channel.posted)]) {
          expect(text).not.toContain(ref);
          expect(text).not.toContain(scope);
          expect(text).not.toContain('conversation-123');
        }
      }
    });
  });

  it('opens no channel before its key is hashed, nor after an unmount while hashing', async () => {
    const view = mount(1);
    expect(FakeBroadcastChannel.open.size).toBe(0);
    view.unmount();
    await settle();
    expect(FakeBroadcastChannel.open.size).toBe(0);
  });

  it('takes no part where the browser has no crypto.subtle', async () => {
    vi.stubGlobal('crypto', {
      getRandomValues: crypto.getRandomValues.bind(crypto),
    });
    const older = mount(1);
    await settle();
    expect(FakeBroadcastChannel.open.size).toBe(0);

    vi.unstubAllGlobals();
    vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
    mount(2);
    await settle();
    expect(older.superseded()).toBe(0);
  });

  it('stays retired', async () => {
    const older = mount(1);
    const newer = mount(2);
    await settle();
    newer.unmount();
    older.rerender();
    expect(older.superseded()).toBe(1);
  });
});
