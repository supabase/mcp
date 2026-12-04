import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import {
  auth,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
  type StoredOAuthClientInformation,
  type StoredOAuthTokens,
} from '@modelcontextprotocol/client';

// The client registers this redirect URI once and keeps it, so the port is fixed.
const REDIRECT_URL = 'http://127.0.0.1:3112/callback';
const REFRESH_WINDOW_MS = 60_000;
const SIGN_IN_AGAIN =
  'The Supabase sign-in is no longer valid. Restart the server with --oauth to sign in again.';
const REFRESH_FAILED =
  'Could not refresh the Supabase sign-in. Try again in a moment.';

type Stored = {
  serverUrl?: string;
  client?: StoredOAuthClientInformation;
  tokens?: StoredOAuthTokens;
  expiresAt?: number;
  discovery?: OAuthDiscoveryState;
};

export type LoginOptions = {
  /** Shows or opens the sign-in URL. Default: print it and open the OS browser. */
  openBrowser?: (url: URL) => void | Promise<void>;
  /** How long to wait for the browser callback. Default: 5 minutes. */
  signInTimeoutMs?: number;
};

function openStore(serverUrl: string) {
  // Same directory the Supabase CLI keeps its login in.
  const path = join(
    process.env.SUPABASE_HOME ?? join(homedir(), '.supabase'),
    'mcp-oauth.json'
  );
  const read = async (): Promise<Stored> => {
    try {
      const stored: Stored = JSON.parse(await readFile(path, 'utf8'));
      // A session for another server must never be sent to this one.
      return stored.serverUrl === serverUrl ? stored : {};
    } catch {
      return {};
    }
  };
  // Writes run one at a time, so two patches can't drop each other's keys.
  let last: Promise<void> = Promise.resolve();
  // A function patch sees the stored state inside the same write.
  const write = (patch: Stored | ((current: Stored) => Stored)) => {
    const next = last.then(async () => {
      const current = await read();
      await mkdir(dirname(path), { recursive: true });
      // A new file each time, so the mode holds and a reader never sees half a write.
      const temp = `${path}.${process.pid}.tmp`;
      await writeFile(
        temp,
        JSON.stringify({
          ...current,
          ...(typeof patch === 'function' ? patch(current) : patch),
          serverUrl,
        }),
        { mode: 0o600 }
      );
      await rename(temp, path);
    });
    last = next.catch(() => {});
    return next;
  };
  return { read, write };
}

function defaultOpenBrowser(url: URL) {
  console.error(`Sign in to Supabase in your browser:\n${url}`);
  const openers: Partial<Record<NodeJS.Platform, string[]>> = {
    darwin: ['open'],
    win32: ['rundll32', 'url.dll,FileProtocolHandler'],
  };
  const [command = 'xdg-open', ...args] = openers[process.platform] ?? [];
  const child = spawn(command, [...args, url.href], {
    stdio: 'ignore',
    detached: true,
  });
  // The URL is printed above, so a missing opener is not fatal.
  child.on('error', () => {});
  child.unref();
}

/** Listens for the browser's redirect and resolves with its `code` and `iss`. */
async function listenForCallback(expectedState: string, timeoutMs: number) {
  let settle!: (outcome: { code: string; iss?: string } | Error) => void;
  const result = new Promise<{ code: string; iss?: string }>(
    (resolve, reject) => {
      settle = (outcome) =>
        outcome instanceof Error ? reject(outcome) : resolve(outcome);
    }
  );
  // The caller awaits this later; an early rejection must not go unhandled.
  result.catch(() => {});

  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'text/plain');
    const target = URL.parse(req.url ?? '/', REDIRECT_URL);
    const searchParams = target?.searchParams ?? new URLSearchParams();
    // Only the redirect that carries our state belongs to this sign-in.
    if (
      target?.pathname !== '/callback' ||
      searchParams.get('state') !== expectedState
    ) {
      res.writeHead(400).end('Unexpected sign-in response.');
      return;
    }
    const error = searchParams.get('error');
    const code = searchParams.get('code');
    if (error || !code) {
      const reason = error ?? 'the response had no code';
      res.end(`Sign-in failed: ${reason}. You can close this tab.`, () =>
        settle(new Error(`Supabase sign-in failed: ${reason}`))
      );
      return;
    }
    res.end('Signed in. You can close this tab.', () =>
      settle({ code, iss: searchParams.get('iss') ?? undefined })
    );
  });
  const timer = setTimeout(
    () => settle(new Error('Timed out waiting for the Supabase sign-in.')),
    timeoutMs
  );
  const close = async () => {
    clearTimeout(timer);
    if (!server.listening) return;
    server.close();
    server.closeAllConnections();
    await once(server, 'close');
  };

  try {
    server.listen(3112, '127.0.0.1');
    await once(server, 'listening');
  } catch (error) {
    clearTimeout(timer);
    throw error;
  }
  return { result, close };
}

/** Signs in if needed and returns a token getter that refreshes on expiry. */
export async function login(
  serverUrl: string,
  {
    openBrowser = defaultOpenBrowser,
    signInTimeoutMs = 5 * 60_000,
  }: LoginOptions = {}
) {
  const store = openStore(serverUrl);
  // Only the sign-in at startup may open a browser. A refresh that fails later
  // must not, because nothing would be listening for the redirect.
  let interactive = true;
  let state: string | undefined;
  let callback: Awaited<ReturnType<typeof listenForCallback>> | undefined;
  // The refresh token the SDK last read, so a refusal clears only that one.
  let refreshTokenInUse: string | undefined;
  // The PKCE verifier belongs to this sign-in attempt, so it stays in memory.
  let codeVerifier: string | undefined;

  const provider: OAuthClientProvider = {
    redirectUrl: REDIRECT_URL,
    clientMetadata: {
      client_name: 'Supabase MCP local dev server',
      redirect_uris: [REDIRECT_URL],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_post',
    },
    state: () => {
      state = randomBytes(16).toString('hex');
      return state;
    },
    clientInformation: async () => (await store.read()).client,
    saveClientInformation: (client) => store.write({ client }),
    tokens: async () => {
      const { tokens } = await store.read();
      refreshTokenInUse = tokens?.refresh_token;
      return tokens;
    },
    saveTokens: (tokens) =>
      store.write({
        tokens,
        expiresAt: Date.now() + (tokens.expires_in ?? 3600) * 1000,
      }),
    saveCodeVerifier: (verifier) => {
      codeVerifier = verifier;
    },
    codeVerifier: () => {
      if (!codeVerifier) throw new Error('No pending sign-in');
      return codeVerifier;
    },
    discoveryState: async () => (await store.read()).discovery,
    saveDiscoveryState: (discovery) => store.write({ discovery }),
    invalidateCredentials: async (scope) => {
      if (scope === 'all' || scope === 'verifier') codeVerifier = undefined;
      const all = scope === 'all';
      let replaced = false;
      await store.write((current) => {
        // Another server process may have refreshed first. Its tokens are good.
        replaced =
          scope === 'tokens' &&
          current.tokens?.refresh_token !== refreshTokenInUse;
        return {
          ...(all || scope === 'client' ? { client: undefined } : {}),
          ...(all || (scope === 'tokens' && !replaced)
            ? { tokens: undefined }
            : {}),
          ...(all || scope === 'discovery' ? { discovery: undefined } : {}),
        };
      });
      // Stop the SDK from spending the other process's refresh token too.
      if (replaced)
        throw new Error('The stored tokens changed during the refresh');
    },
    redirectToAuthorization: async (url) => {
      if (!interactive || !state) throw new Error(SIGN_IN_AGAIN);
      // Listen first, so a busy port fails before the browser opens.
      callback = await listenForCallback(state, signInTimeoutMs);
      await openBrowser(url);
    },
  };

  const isFresh = ({ tokens, expiresAt = 0 }: Stored) =>
    tokens !== undefined && expiresAt >= Date.now() + REFRESH_WINDOW_MS;

  if (!isFresh(await store.read())) {
    try {
      if ((await auth(provider, { serverUrl })) === 'REDIRECT') {
        if (!callback) throw new Error('No pending sign-in');
        const { code, iss } = await callback.result;
        await auth(provider, { serverUrl, authorizationCode: code, iss });
        codeVerifier = undefined;
      }
    } finally {
      await callback?.close();
    }
  }
  interactive = false;

  // Refresh tokens are single use, so concurrent callers share one refresh.
  let refreshing: Promise<void> | undefined;
  return async () => {
    let stored = await store.read();
    if (!isFresh(stored)) {
      refreshing ??= auth(provider, { serverUrl })
        .then(
          (result) => result === 'AUTHORIZED',
          // The SDK asks for a new sign-in after any failed refresh.
          () => false
        )
        .then(async (refreshed) => {
          const current = await store.read();
          // Tokens that are still stored were not refused, so the failure can pass.
          if (!refreshed && !isFresh(current))
            throw new Error(current.tokens ? REFRESH_FAILED : SIGN_IN_AGAIN);
        })
        .finally(() => {
          refreshing = undefined;
        });
      await refreshing;
      stored = await store.read();
    }
    if (!stored.tokens) throw new Error(SIGN_IN_AGAIN);
    return stored.tokens.access_token;
  };
}
