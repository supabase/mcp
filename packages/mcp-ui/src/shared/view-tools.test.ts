import { App } from '@modelcontextprotocol/ext-apps';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerViewTool, type ViewTool } from './view-tools';

const tool: ViewTool = {
  name: 'refresh_test_view',
  description: 'Reloads the test view.',
  handler: vi.fn(async () => 'Done.'),
};

/** A fake app: `registerTool` returns a handle whose `disable` is a spy. */
function fakeApp() {
  const registered = { disable: vi.fn() };
  const registerTool = vi.fn((..._args: unknown[]) => registered);
  return {
    app: { registerTool } as unknown as App,
    registerTool,
    registered,
    /** The callback the app was given. */
    callback: () => registerTool.mock.calls[0]![2] as () => Promise<unknown>,
  };
}

afterEach(() => {
  delete (document as { modelContext?: unknown }).modelContext;
  vi.clearAllMocks();
});

describe('registerViewTool', () => {
  it('registers with the app, which calls the handler', async () => {
    const { app, registerTool, callback } = fakeApp();
    registerViewTool(app, tool);

    expect(registerTool).toHaveBeenCalledTimes(1);
    expect(registerTool).toHaveBeenCalledWith(
      'refresh_test_view',
      { description: 'Reloads the test view.' },
      expect.any(Function)
    );
    await expect(callback()()).resolves.toEqual({
      content: [{ type: 'text', text: 'Done.' }],
    });
  });

  it('reports a thrown error as an error text result', async () => {
    const failing: ViewTool = {
      ...tool,
      handler: vi.fn(async () => {
        throw new Error('Could not reload.');
      }),
    };
    const { app, callback } = fakeApp();
    registerViewTool(app, failing);

    await expect(callback()()).resolves.toEqual({
      content: [{ type: 'text', text: 'Could not reload.' }],
      isError: true,
    });
  });

  it('reports a thrown non-Error as its string', async () => {
    const throwing: ViewTool = {
      ...tool,
      handler: vi.fn(async () => {
        throw 'plain string';
      }),
    };
    const { app, callback } = fakeApp();
    registerViewTool(app, throwing);

    await expect(callback()()).resolves.toEqual({
      content: [{ type: 'text', text: 'plain string' }],
      isError: true,
    });
  });

  it("returns the app's handle, which disables the tool", () => {
    const { app, registered } = fakeApp();

    registerViewTool(app, tool).disable();

    expect(registered.disable).toHaveBeenCalledTimes(1);
  });
});

describe('registerViewTool with the SDK', () => {
  it('mirrors the tool to WebMCP once, and removes the mirror when disabled', async () => {
    const registerWebMcp = vi.fn(
      (
        _tool: {
          name: string;
          execute: (
            input: object,
            options: { signal: AbortSignal }
          ) => Promise<unknown>;
        },
        _options: { signal: AbortSignal }
      ) => Promise.resolve(undefined)
    );
    Object.defineProperty(document, 'modelContext', {
      value: { registerTool: registerWebMcp },
      configurable: true,
    });
    const app = new App({ name: 'test', version: '0.0.0' });

    const handle = registerViewTool(app, tool);
    await vi.waitFor(() => expect(registerWebMcp).toHaveBeenCalledTimes(1));
    const [mirror, { signal }] = registerWebMcp.mock.calls[0]!;
    expect(mirror.name).toBe('refresh_test_view');
    const call = { signal: new AbortController().signal };
    await expect(mirror.execute({}, call)).resolves.toEqual({
      content: [{ type: 'text', text: 'Done.' }],
    });
    expect(signal.aborted).toBe(false);

    handle.disable();
    expect(signal.aborted).toBe(true);
    expect(registerWebMcp).toHaveBeenCalledTimes(1);
  });
});
