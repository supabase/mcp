import type {
  App,
  McpUiHostCapabilities,
} from '@modelcontextprotocol/ext-apps';
import { vi } from 'vitest';

/** What the mocked `useApp` reads from, and records into. */
export const sdk = {
  capabilities: {} as McpUiHostCapabilities,
  /** What happened to the fake app, in order. */
  log: [] as string[],
  app: undefined as unknown as App,
  /** Every app created, in order. */
  apps: [] as App[],
  /** The capabilities the view declared to the host. */
  declared: undefined as unknown,
  /** The `autoResize` the view gave `useApp`. */
  autoResize: undefined as boolean | undefined,
  /** Size reports started (`on`) and stopped (`off`) on the app, in order. */
  sizeReports: [] as ('on' | 'off')[],
  /** Sizes the view sent itself (`sendSizeChanged`), in order. */
  sizesSent: [] as unknown[],
  hostContext: undefined as unknown,
  /** Runs right after `onAppCreated`, before the app is in state. */
  afterCreate: undefined as ((app: App) => void) | undefined,
  /** How the host answers `requestDisplayMode`: by default, as asked. */
  answerDisplayMode: undefined as
    | ((params: { mode: string }) => Promise<{ mode: string }>)
    | undefined,
};

/**
 * The module the hook's tests mock `@modelcontextprotocol/ext-apps/react` with.
 * It creates the fake app, calls `onAppCreated`, then "connects" on the next
 * effect, as the SDK's `useApp` does. Each test file calls `vi.mock` itself,
 * since `vi.mock` is hoisted per test file.
 */
export async function mockExtAppsReact() {
  const { useEffect, useState } = await import('react');
  return {
    useHostStyles: () => {},
    useApp: ({
      capabilities,
      autoResize,
      onAppCreated,
    }: {
      capabilities?: unknown;
      autoResize?: boolean;
      onAppCreated?: (app: App) => void;
    }) => {
      sdk.declared = capabilities;
      sdk.autoResize = autoResize;
      const [app, setApp] = useState<App | null>(null);
      useEffect(() => {
        // The view's listeners, by event, as the SDK's `App` keeps them.
        const listeners = new Map<string, Set<(params: unknown) => void>>();
        const created = {
          listeners,
          addEventListener: (event: string, listener: () => void) => {
            if (!listeners.has(event)) listeners.set(event, new Set());
            listeners.get(event)!.add(listener);
          },
          removeEventListener: (event: string, listener: () => void) => {
            listeners.get(event)?.delete(listener);
          },
          registerTool: vi.fn((name: string) => {
            sdk.log.push(`registered ${name}`);
            return { disable: vi.fn() };
          }),
          getHostCapabilities: () => sdk.capabilities,
          getHostContext: () => sdk.hostContext,
          getHostVersion: () => ({ name: 'ChatGPT', version: '9.9' }),
          openLink: vi.fn().mockResolvedValue({}),
          sendMessage: vi.fn().mockResolvedValue({}),
          updateModelContext: vi.fn().mockResolvedValue({}),
          callServerTool: vi.fn().mockResolvedValue({
            content: [{ type: 'text', text: '{"ok":true}' }],
          }),
          requestDisplayMode: vi.fn(
            async (params: { mode: string }) =>
              (await sdk.answerDisplayMode?.(params)) ?? { mode: params.mode }
          ),
          sendSizeChanged: vi.fn(async (params: unknown) => {
            sdk.sizesSent.push(params);
          }),
          setupSizeChangedNotifications: vi.fn(() => {
            sdk.sizeReports.push('on');
            return () => sdk.sizeReports.push('off');
          }),
        } as unknown as App;
        sdk.app = created;
        sdk.apps.push(created);
        onAppCreated?.(created);
        sdk.afterCreate?.(created);
        sdk.log.push('connected');
        setApp(created);
      }, []);
      return { app, isConnected: Boolean(app), error: null };
    },
  };
}

/** Puts the fake SDK back as the next test expects it. */
export function resetSdk() {
  sdk.afterCreate = undefined;
  sdk.answerDisplayMode = undefined;
  sdk.hostContext = undefined;
  sdk.capabilities = {};
  sdk.log = [];
  sdk.apps = [];
  sdk.sizeReports = [];
  sdk.sizesSent = [];
}
