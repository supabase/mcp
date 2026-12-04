import { createHash } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { connect, createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IssuerMismatchError } from '@modelcontextprotocol/client';
import { http, HttpResponse, passthrough } from 'msw';
import { setupServer } from 'msw/node';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from 'vitest';

import { login } from './oauth-client.js';

/**
 * Safety guard. Points the home directory at a scratch directory before the
 * module under test loads, so code that ignores SUPABASE_HOME, or resolves the
 * store path at import time, cannot touch the real `~/.supabase`.
 */
const homeGuard = await vi.hoisted(async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const realHome = process.env.HOME;
  const dir = mkdtempSync(join(tmpdir(), 'mcp-oauth-client-test-home-'));
  process.env.HOME = dir;
  return { dir, realHome };
});

/**
 * Safety guard, not an assertion seam. No test here may launch a real browser.
 * Every child process is refused, except in the default-opener test, which
 * allows a bare command name so the real lookup fails in an empty `PATH`.
 */
const browserGuard = vi.hoisted(() => ({
  allowBareCommands: false,
  emptyPath: '',
  refused: [] as string[],
}));

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const names = [
    'spawn',
    'spawnSync',
    'exec',
    'execSync',
    'execFile',
    'execFileSync',
    'fork',
  ] as const;
  const guarded = Object.fromEntries(
    names.map((name) => [
      name,
      (...args: unknown[]) => {
        const command = String(args[0]);
        const program = command.trim().split(/\s+/)[0] ?? '';
        const allowed =
          browserGuard.allowBareCommands &&
          !program.includes('/') &&
          browserGuard.emptyPath !== '' &&
          process.env.PATH === browserGuard.emptyPath;
        if (!allowed) {
          browserGuard.refused.push(`${name} ${command}`);
          throw new Error(`test guard: refused child_process.${name}`);
        }
        return (actual[name] as (...rest: unknown[]) => unknown)(...args);
      },
    ])
  );
  return { ...actual, ...guarded, default: { ...actual, ...guarded } };
});

const SERVER_URL = 'https://mcp.example.test/mcp';
const ISSUER = 'https://auth.example.test';
const AUTHORIZATION_ENDPOINT = `${ISSUER}/authorize`;
const CALLBACK_URL = 'http://127.0.0.1:3112/callback';
const CALLBACK_PORT = 3112;
const AUTH_CODE = 'auth-code-1';
/** Long enough for a loopback round trip, short enough to free the port after a failed test. */
const TEST_SIGN_IN_TIMEOUT_MS = 2000;
/** 2100-01-01T00:00:00Z in epoch milliseconds, the unit of the store's `expiresAt`. */
const FAR_FUTURE_EXPIRES_AT = 4102444800000;

const resourceMetadata = {
  resource: SERVER_URL,
  authorization_servers: [ISSUER],
};

type TokenReply = () => Response;

/** A token response for sign-in or refresh number `n`. */
function issue(n: number, expiresIn: number): TokenReply {
  return () =>
    HttpResponse.json({
      access_token: `access-token-${n}`,
      token_type: 'Bearer',
      expires_in: expiresIn,
      refresh_token: `refresh-token-${n}`,
    });
}

let tokenReply: TokenReply;
let tokenRequests: URLSearchParams[];
let registrationRequests: number;

function grantTypes(from = 0) {
  return tokenRequests.slice(from).map((params) => params.get('grant_type'));
}

const authorizationServer = setupServer(
  http.get(
    'https://mcp.example.test/.well-known/oauth-protected-resource',
    () => HttpResponse.json(resourceMetadata)
  ),
  http.get(
    'https://mcp.example.test/.well-known/oauth-protected-resource/mcp',
    () => HttpResponse.json(resourceMetadata)
  ),
  http.get(`${ISSUER}/.well-known/oauth-authorization-server`, () =>
    HttpResponse.json({
      issuer: ISSUER,
      authorization_endpoint: AUTHORIZATION_ENDPOINT,
      token_endpoint: `${ISSUER}/token`,
      registration_endpoint: `${ISSUER}/register`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none', 'client_secret_post'],
      authorization_response_iss_parameter_supported: true,
    })
  ),
  http.post(`${ISSUER}/register`, async ({ request }) => {
    registrationRequests++;
    return HttpResponse.json(
      {
        ...((await request.json()) as Record<string, unknown>),
        client_id: 'test-client-id',
      },
      { status: 201 }
    );
  }),
  http.post(`${ISSUER}/token`, async ({ request }) => {
    tokenRequests.push(new URLSearchParams(await request.text()));
    // Keeps concurrent getter calls overlapping while a refresh is in flight.
    await new Promise((resolve) => setTimeout(resolve, 20));
    return tokenReply();
  }),
  // The test plays the browser against the real loopback callback listener.
  http.all(`http://127.0.0.1:${CALLBACK_PORT}/*`, () => passthrough())
);

/** `undefined` when a TCP connection to the callback port succeeds, the error code otherwise. */
async function callbackPortConnectError(): Promise<string | undefined> {
  const socket = connect({ host: '127.0.0.1', port: CALLBACK_PORT });
  try {
    return await new Promise((resolve) => {
      socket.once('connect', () => resolve(undefined));
      socket.once('error', (error: NodeJS.ErrnoException) =>
        resolve(error.code ?? 'UNKNOWN')
      );
    });
  } finally {
    socket.destroy();
  }
}

/** O6: nothing listens on the callback port. */
async function expectCallbackPortClosed() {
  expect(await callbackPortConnectError()).toBe('ECONNREFUSED');
}

/** Plays the browser being redirected back to the callback. */
async function playCallback(params: Record<string, string>) {
  const response = await fetch(
    `${CALLBACK_URL}?${new URLSearchParams(params)}`,
    {
      redirect: 'manual',
    }
  );
  await response.arrayBuffer();
  return response;
}

/**
 * Sends one request with a raw request target over a plain socket, so no
 * client-side URL parser sees the target. Returns the status and the header
 * block, or no status when the listener sends nothing back.
 */
async function rawCallbackRequest(target: string) {
  const socket = connect({ host: '127.0.0.1', port: CALLBACK_PORT });
  try {
    const text = await new Promise<string>((resolve) => {
      let received = '';
      const done = () => resolve(received);
      // Guard for a listener that never answers. A working one answers at once.
      const guard = setTimeout(done, 500);
      socket.setEncoding('utf8');
      socket.on('data', (chunk: string) => {
        received += chunk;
        if (received.includes('\r\n\r\n')) {
          clearTimeout(guard);
          done();
        }
      });
      socket.once('error', done);
      socket.once('close', done);
      socket.once('connect', () =>
        socket.write(
          `GET ${target} HTTP/1.1\r\nHost: 127.0.0.1:${CALLBACK_PORT}\r\nConnection: close\r\n\r\n`
        )
      );
    });
    const status = text.match(/^HTTP\/1\.[01] (\d{3})/)?.[1];
    return {
      status: status === undefined ? undefined : Number(status),
      head: text.split('\r\n\r\n')[0] ?? '',
    };
  } finally {
    socket.destroy();
  }
}

type LoginOptions = NonNullable<Parameters<typeof login>[1]>;

let scratchDir: string;
let sessionFile: string;
let savedEnv: Record<'PATH' | 'SUPABASE_HOME', string | undefined>;
let startedLogins: Array<Promise<unknown>>;
let blocker: Server | undefined;

/** Starts `login` with a recording `openBrowser` and a short sign-in timeout. */
function startLogin(options: LoginOptions = {}) {
  const opened: URL[] = [];
  const listenerUpWhenOpened: boolean[] = [];
  let resolveFirstOpen!: (url: URL) => void;
  const firstOpen = new Promise<URL>((resolve) => {
    resolveFirstOpen = resolve;
  });
  const result = Promise.resolve().then(() =>
    login(SERVER_URL, {
      openBrowser: async (url) => {
        listenerUpWhenOpened.push(
          (await callbackPortConnectError()) === undefined
        );
        opened.push(url);
        resolveFirstOpen(url);
      },
      signInTimeoutMs: TEST_SIGN_IN_TIMEOUT_MS,
      ...options,
    })
  );
  result.catch(() => {});
  startedLogins.push(result);
  return {
    result,
    opened,
    listenerUpWhenOpened,
    /** The URL handed to `openBrowser`. Fails when `login` settles first. */
    authorizationUrl: () =>
      Promise.race([
        firstOpen,
        result.then(
          () => {
            throw new Error('login resolved before openBrowser was called');
          },
          (error) => {
            throw new Error(
              `login rejected before openBrowser was called: ${error} (refused child processes: ${JSON.stringify(browserGuard.refused)})`,
              { cause: error }
            );
          }
        ),
      ]),
  };
}

/** Runs a complete browser sign-in and returns the getter. */
async function signIn() {
  const attempt = startLogin();
  const url = await attempt.authorizationUrl();
  await playCallback({
    code: AUTH_CODE,
    state: url.searchParams.get('state') ?? '',
    iss: ISSUER,
  });
  const getToken = await attempt.result;
  return { ...attempt, getToken };
}

function readSessionFile(): Record<string, unknown> {
  return JSON.parse(readFileSync(sessionFile, 'utf8'));
}

function sessionFileMode() {
  return statSync(sessionFile).mode & 0o777;
}

beforeAll(() => {
  authorizationServer.listen({ onUnhandledRequest: 'error' });
});

afterAll(() => {
  authorizationServer.close();
  if (homeGuard.realHome === undefined) delete process.env.HOME;
  else process.env.HOME = homeGuard.realHome;
  rmSync(homeGuard.dir, { recursive: true, force: true });
});

beforeEach(() => {
  scratchDir = mkdtempSync(join(tmpdir(), 'mcp-oauth-client-test-'));
  const supabaseHome = join(scratchDir, 'supabase-home');
  const emptyPath = join(scratchDir, 'empty-path');
  for (const dir of [supabaseHome, emptyPath]) mkdirSync(dir);
  // Nothing a previous test left in the guard home may reach this test.
  rmSync(join(homeGuard.dir, '.supabase'), { recursive: true, force: true });
  sessionFile = join(supabaseHome, 'mcp-oauth.json');

  savedEnv = {
    PATH: process.env.PATH,
    SUPABASE_HOME: process.env.SUPABASE_HOME,
  };
  process.env.SUPABASE_HOME = supabaseHome;
  // Guard: no opener program can be found.
  process.env.PATH = emptyPath;
  browserGuard.allowBareCommands = false;
  browserGuard.emptyPath = emptyPath;
  browserGuard.refused = [];

  tokenReply = issue(1, 3600);
  tokenRequests = [];
  registrationRequests = 0;
  startedLogins = [];
  blocker = undefined;
});

afterEach(async () => {
  try {
    // A sign-in a failed test left pending ends at its own short timeout.
    await Promise.race([
      Promise.allSettled(startedLogins),
      new Promise((resolve) =>
        setTimeout(resolve, TEST_SIGN_IN_TIMEOUT_MS + 1000)
      ),
    ]);
    if (blocker?.listening) {
      blocker.close();
      await once(blocker, 'close');
    }
  } finally {
    vi.restoreAllMocks();
    authorizationServer.resetHandlers();
    for (const [name, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(scratchDir, { recursive: true, force: true });
  }
  // Tests share the fixed callback port, so a leaked listener must be loud.
  expect(await callbackPortConnectError()).toBe('ECONNREFUSED');
});

describe('login', () => {
  test('O1: listens before opening the browser and exchanges the callback code for the access token', async () => {
    const attempt = startLogin();
    const url = await attempt.authorizationUrl();

    expect(attempt.listenerUpWhenOpened).toEqual([true]);
    expect(`${url.origin}${url.pathname}`).toBe(AUTHORIZATION_ENDPOINT);
    const state = url.searchParams.get('state');
    expect(state).toBeTruthy();
    expect(url.searchParams.get('code_challenge')).toBeTruthy();
    expect(url.searchParams.get('redirect_uri')).toBe(CALLBACK_URL);

    await playCallback({ code: AUTH_CODE, state: state ?? '', iss: ISSUER });
    const getToken = await attempt.result;
    await expectCallbackPortClosed();

    expect(await getToken()).toBe('access-token-1');
    expect(grantTypes()).toEqual(['authorization_code']);
    expect(tokenRequests[0]?.get('code')).toBe(AUTH_CODE);
    expect(attempt.opened).toHaveLength(1);
  });

  test('O1: rejects a callback without iss when the server advertises the iss parameter', async () => {
    const attempt = startLogin();
    const url = await attempt.authorizationUrl();

    await playCallback({
      code: AUTH_CODE,
      state: url.searchParams.get('state') ?? '',
    });

    const error = await attempt.result.then(
      () => undefined,
      (caught: unknown) => caught
    );
    expect(error).toBeInstanceOf(IssuerMismatchError);
    expect(error).toMatchObject({
      kind: 'authorization_response',
      expected: 'https://auth.example.test',
    });
    // The code is never redeemed when the issuer check fails.
    expect(tokenRequests).toEqual([]);
    await expectCallbackPortClosed();
  });

  test('O2: answers a callback with a missing or wrong state with 400 and keeps waiting', async () => {
    const attempt = startLogin();
    const url = await attempt.authorizationUrl();
    const state = url.searchParams.get('state') ?? '';
    expect(state).not.toBe('');

    const missing = await playCallback({ code: 'attacker-code', iss: ISSUER });
    expect(missing.status).toBe(400);
    const wrong = await playCallback({
      code: 'attacker-code',
      state: `${state}-wrong`,
      iss: ISSUER,
    });
    expect(wrong.status).toBe(400);

    const stillPending = Symbol('still pending');
    const settled = await Promise.race([
      attempt.result.then(
        () => 'resolved',
        () => 'rejected'
      ),
      new Promise((resolve) => setTimeout(() => resolve(stillPending), 50)),
    ]);
    expect(settled).toBe(stillPending);
    expect(tokenRequests).toEqual([]);

    await playCallback({ code: AUTH_CODE, state, iss: ISSUER });
    const getToken = await attempt.result;
    expect(await getToken()).toBe('access-token-1');
    expect(tokenRequests.map((params) => params.get('code'))).toEqual([
      AUTH_CODE,
    ]);
  });

  test('O3: rejects with the error an error callback carries', async () => {
    const attempt = startLogin();
    const url = await attempt.authorizationUrl();

    await playCallback({
      error: 'access_denied',
      state: url.searchParams.get('state') ?? '',
      iss: ISSUER,
    });

    await expect(attempt.result).rejects.toThrow(/access_denied/);
    await expectCallbackPortClosed();
  });

  test('O4: rejects when no callback arrives within signInTimeoutMs', async () => {
    const attempt = startLogin({ signInTimeoutMs: 50 });
    // The browser opened, so only the missing callback can end the sign-in.
    await attempt.authorizationUrl();

    await expect(attempt.result).rejects.toThrow(/Timed out/);
    expect(tokenRequests).toEqual([]);
    await expectCallbackPortClosed();
  });

  test('O5: rejects without opening the browser when port 3112 is in use', async () => {
    blocker = createServer();
    blocker.listen(CALLBACK_PORT, '127.0.0.1');
    await once(blocker, 'listening');

    const attempt = startLogin();

    await expect(attempt.result).rejects.toMatchObject({ code: 'EADDRINUSE' });
    expect(attempt.opened).toEqual([]);
  });

  test('O7: writes the session file with mode 0600 and without the PKCE verifier', async () => {
    await signIn();

    expect(sessionFileMode()).toBe(0o600);
    // A write through a temp file and a rename leaves only the session file.
    expect(readdirSync(join(scratchDir, 'supabase-home'))).toEqual([
      'mcp-oauth.json',
    ]);

    const text = readFileSync(sessionFile, 'utf8');
    const verifier = tokenRequests[0]?.get('code_verifier');
    expect(verifier).toBeTruthy();
    expect(text).not.toContain(verifier);
    const storedVerifiers: unknown[] = [];
    JSON.parse(text, (key, value) => {
      if (key === 'codeVerifier' && value != null && value !== '') {
        storedVerifiers.push(value);
      }
      return value;
    });
    expect(storedVerifiers).toEqual([]);
  });

  test('O7: narrows a session file with mode 0644 to 0600 on the next write', async () => {
    tokenReply = issue(1, 1);
    const { getToken } = await signIn();
    chmodSync(sessionFile, 0o644);
    expect(sessionFileMode()).toBe(0o644);

    // The stored token is inside the refresh window, so the getter writes new tokens.
    tokenReply = issue(2, 3600);
    expect(await getToken()).toBe('access-token-2');

    expect(sessionFileMode()).toBe(0o600);
  });

  test('O8: reuses stored tokens that are not near expiry without a token request or a browser', async () => {
    await signIn();
    const requestsAfterSignIn = tokenRequests.length;

    const second = startLogin();
    const getToken = await second.result;

    expect(await getToken()).toBe('access-token-1');
    expect(grantTypes(requestsAfterSignIn)).toEqual([]);
    expect(second.opened).toEqual([]);
  });

  test('O9: refreshes expired stored tokens once without a browser', async () => {
    tokenReply = issue(1, 1);
    await signIn();
    const requestsAfterSignIn = tokenRequests.length;
    tokenReply = issue(2, 3600);

    const second = startLogin();
    const getToken = await second.result;

    expect(await getToken()).toBe('access-token-2');
    expect(grantTypes(requestsAfterSignIn)).toEqual(['refresh_token']);
    expect(tokenRequests.at(-1)?.get('refresh_token')).toBe('refresh-token-1');
    expect(second.opened).toEqual([]);
  });

  test('O10: shares one refresh between concurrent getter calls', async () => {
    tokenReply = issue(1, 1);
    const { getToken } = await signIn();
    const requestsAfterSignIn = tokenRequests.length;
    tokenReply = issue(2, 3600);

    const tokens = await Promise.all([
      getToken(),
      getToken(),
      getToken(),
      getToken(),
      getToken(),
    ]);

    expect(tokens).toEqual([
      'access-token-2',
      'access-token-2',
      'access-token-2',
      'access-token-2',
      'access-token-2',
    ]);
    expect(grantTypes(requestsAfterSignIn)).toEqual(['refresh_token']);
  });

  test('O11: a refused refresh rejects with a restart hint every time and never opens a browser', async () => {
    tokenReply = issue(1, 1);
    const { getToken, opened } = await signIn();
    const requestsAfterSignIn = tokenRequests.length;
    tokenReply = () =>
      HttpResponse.json({ error: 'invalid_grant' }, { status: 400 });

    const first = await getToken().then(
      () => undefined,
      (error: unknown) => error
    );
    expect(first).toBeInstanceOf(Error);
    expect((first as Error).message).toMatch(/--oauth/);
    // The refusal came from the token endpoint, not from an earlier failure.
    expect(grantTypes(requestsAfterSignIn)).toContain('refresh_token');

    const second = await getToken().then(
      () => undefined,
      (error: unknown) => error
    );
    expect(second).toBeInstanceOf(Error);
    expect((second as Error).message).toMatch(/--oauth/);

    expect(opened).toHaveLength(1);
  });

  test.each<{ label: string; failure: TokenReply }>([
    {
      label: 'a 5xx answer',
      failure: () =>
        HttpResponse.json({ error: 'server_error' }, { status: 500 }),
    },
    { label: 'a network error', failure: () => HttpResponse.error() },
  ])(
    'O12: a refresh that fails with $label rejects with "Could not refresh", opens no browser and keeps the stored tokens',
    async ({ failure }) => {
      tokenReply = issue(1, 1);
      const { getToken, opened } = await signIn();
      const requestsAfterSignIn = tokenRequests.length;
      tokenReply = failure;

      const error = await getToken().then(
        () => undefined,
        (caught: unknown) => caught
      );
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toContain('Could not refresh');
      expect((error as Error).message).not.toMatch(/no longer valid/i);
      expect(grantTypes(requestsAfterSignIn)).toContain('refresh_token');
      expect(opened).toHaveLength(1);
      expect(readFileSync(sessionFile, 'utf8')).toContain('refresh-token-1');

      tokenReply = issue(2, 3600);
      expect(await getToken()).toBe('access-token-2');
      expect(tokenRequests.at(-1)?.get('grant_type')).toBe('refresh_token');
      expect(tokenRequests.at(-1)?.get('refresh_token')).toBe(
        'refresh-token-1'
      );
      expect(opened).toHaveLength(1);
    }
  );

  test('O15: a refused refresh resolves with the stored access token when another process stored fresh tokens first', async () => {
    tokenReply = issue(1, 1);
    const { getToken, opened } = await signIn();
    const requestsAfterSignIn = tokenRequests.length;
    const otherProcessTokens = {
      access_token: 'access-token-other-process',
      token_type: 'Bearer',
      expires_in: 3600,
      refresh_token: 'refresh-token-other-process',
      // The SDK stamps stored tokens with the issuer that granted them.
      issuer: 'https://auth.example.test',
    };
    tokenReply = () => {
      // Another server process refreshed first: it used up the refresh token
      // and stored its own tokens for the same server.
      writeFileSync(
        sessionFile,
        JSON.stringify({
          ...readSessionFile(),
          serverUrl: 'https://mcp.example.test/mcp',
          tokens: otherProcessTokens,
          expiresAt: FAR_FUTURE_EXPIRES_AT,
        })
      );
      return HttpResponse.json({ error: 'invalid_grant' }, { status: 400 });
    };

    expect(await getToken()).toBe('access-token-other-process');

    expect(grantTypes(requestsAfterSignIn)).toEqual(['refresh_token']);
    expect(tokenRequests.at(-1)?.get('refresh_token')).toBe('refresh-token-1');
    expect(readSessionFile()).toMatchObject({
      serverUrl: 'https://mcp.example.test/mcp',
      tokens: otherProcessTokens,
    });
    expect(opened).toHaveLength(1);
  });

  test('O16: answers a request target the URL parser rejects with 400 and keeps waiting', async () => {
    const attempt = startLogin();
    const url = await attempt.authorizationUrl();

    const reply = await rawCallbackRequest('//');
    expect(reply.status).toBe(400);

    await playCallback({
      code: AUTH_CODE,
      state: url.searchParams.get('state') ?? '',
      iss: ISSUER,
    });
    const getToken = await attempt.result;
    expect(await getToken()).toBe('access-token-1');
  });

  test('O17: a 400 callback response is text/plain', async () => {
    const attempt = startLogin();
    const url = await attempt.authorizationUrl();
    const state = url.searchParams.get('state') ?? '';

    const refused = await playCallback({
      code: AUTH_CODE,
      state: `${state}-wrong`,
      iss: ISSUER,
    });
    // Ends the sign-in so the callback port is free for the next test.
    await playCallback({ code: AUTH_CODE, state, iss: ISSUER });
    await attempt.result;

    expect(refused.status).toBe(400);
    expect(refused.headers.get('content-type') ?? '').toMatch(/^text\/plain/);
  });

  test('O17: the success callback response is text/plain', async () => {
    const attempt = startLogin();
    const url = await attempt.authorizationUrl();

    const done = await playCallback({
      code: AUTH_CODE,
      state: url.searchParams.get('state') ?? '',
      iss: ISSUER,
    });
    await attempt.result;

    expect(done.headers.get('content-type') ?? '').toMatch(/^text\/plain/);
  });

  test('O17: the error callback response is text/plain', async () => {
    const attempt = startLogin();
    const url = await attempt.authorizationUrl();

    const failed = await playCallback({
      error: 'access_denied',
      state: url.searchParams.get('state') ?? '',
      iss: ISSUER,
    });
    await expect(attempt.result).rejects.toThrow(/access_denied/);

    expect(failed.headers.get('content-type') ?? '').toMatch(/^text\/plain/);
  });

  test('O18: the session file has no codeVerifier key while a sign-in is pending', async () => {
    const attempt = startLogin();
    const url = await attempt.authorizationUrl();

    // The browser is open and no callback has arrived: the sign-in is pending.
    const pendingText = existsSync(sessionFile)
      ? readFileSync(sessionFile, 'utf8')
      : undefined;

    // Ends the sign-in so the callback port is free for the next test.
    await playCallback({
      code: AUTH_CODE,
      state: url.searchParams.get('state') ?? '',
      iss: ISSUER,
    });
    await attempt.result;

    const verifierKeys: string[] = [];
    if (pendingText !== undefined) {
      JSON.parse(pendingText, (key, value) => {
        if (key === 'codeVerifier') verifierKeys.push(key);
        return value;
      });
    }
    expect(verifierKeys).toEqual([]);
  });

  test('O18: a codeVerifier another process writes to the session file during a pending sign-in is not used for the token request', async () => {
    const attempt = startLogin();
    const url = await attempt.authorizationUrl();
    const challenge = url.searchParams.get('code_challenge');
    expect(challenge).toBeTruthy();
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');

    // Another process rewrites the session file and leaves its own verifier.
    writeFileSync(
      sessionFile,
      JSON.stringify({
        ...(existsSync(sessionFile) ? readSessionFile() : {}),
        codeVerifier: 'someone-elses-verifier',
      })
    );

    await playCallback({
      code: AUTH_CODE,
      state: url.searchParams.get('state') ?? '',
      iss: ISSUER,
    });
    const getToken = await attempt.result;
    expect(await getToken()).toBe('access-token-1');

    expect(grantTypes()).toEqual(['authorization_code']);
    const verifier = tokenRequests[0]?.get('code_verifier') ?? '';
    expect(verifier).not.toBe('someone-elses-verifier');
    expect(createHash('sha256').update(verifier).digest('base64url')).toBe(
      challenge
    );
  });

  test('O14: a completed sign-in records the serverUrl in the session file', async () => {
    await signIn();

    expect(readSessionFile().serverUrl).toBe('https://mcp.example.test/mcp');
  });

  test.each<{
    label: string;
    rewrite: (stored: Record<string, unknown>) => Record<string, unknown>;
  }>([
    {
      label: 'another serverUrl',
      rewrite: (stored) => ({
        ...stored,
        serverUrl: 'https://other.example.test/mcp',
      }),
    },
    {
      label: 'no serverUrl',
      rewrite: ({ serverUrl: _dropped, ...rest }) => rest,
    },
  ])(
    'O14: a session file with fresh tokens for $label leads to a full sign-in',
    async ({ rewrite }) => {
      await signIn();
      expect(registrationRequests).toBe(1);
      const stored = rewrite(readSessionFile());
      // The stored tokens are fresh, so only the serverUrl can force a sign-in.
      expect(JSON.stringify(stored)).toContain('access-token-1');
      writeFileSync(sessionFile, JSON.stringify(stored));
      tokenReply = issue(2, 3600);

      const second = startLogin();
      const url = await second.authorizationUrl();
      await playCallback({
        code: AUTH_CODE,
        state: url.searchParams.get('state') ?? '',
        iss: ISSUER,
      });
      const getToken = await second.result;

      expect(second.opened).toHaveLength(1);
      expect(await getToken()).toBe('access-token-2');
      expect(grantTypes()).toEqual([
        'authorization_code',
        'authorization_code',
      ]);
      // The stored client belonged to the other server, so a new one is registered.
      expect(registrationRequests).toBe(2);
      const after = readSessionFile();
      expect(after.serverUrl).toBe('https://mcp.example.test/mcp');
      expect(JSON.stringify(after)).not.toContain('access-token-1');
    }
  );

  test('O13: the default opener prints the sign-in URL and survives a missing opener program', async (context) => {
    // Prove a bare command cannot be found before the real opener may run.
    const actual =
      await vi.importActual<typeof import('node:child_process')>(
        'node:child_process'
      );
    const probe = actual.spawnSync('open', ['-h']);
    if ((probe.error as NodeJS.ErrnoException | undefined)?.code !== 'ENOENT') {
      context.skip();
    }
    browserGuard.allowBareCommands = true;

    const printed = vi.spyOn(console, 'error').mockImplementation(() => {});
    const uncaught: unknown[] = [];
    const onUncaught = (error: unknown) => uncaught.push(error);
    process.on('uncaughtException', onUncaught);
    try {
      const result = Promise.resolve().then(() =>
        login(SERVER_URL, { signInTimeoutMs: TEST_SIGN_IN_TIMEOUT_MS })
      );
      result.catch(() => {});
      startedLogins.push(result);

      const printedUrl = () =>
        printed.mock.calls
          .flat()
          .map(String)
          .join('\n')
          .match(/https:\/\/auth\.example\.test\/authorize\S*/)?.[0];
      const settledEarly = Symbol('settled early');
      const outcome = await Promise.race([
        vi.waitFor(
          () => {
            const found = printedUrl();
            if (!found) throw new Error('the sign-in URL was not printed');
            return found;
          },
          { timeout: 1500, interval: 5 }
        ),
        result.then(
          () => settledEarly,
          () => settledEarly
        ),
      ]);
      if (outcome === settledEarly) {
        // Surfaces the rejection, or fails when login resolved with no sign-in.
        await result;
        throw new Error('login resolved before the sign-in URL was printed');
      }
      const url = new URL(outcome as string);

      await playCallback({
        code: AUTH_CODE,
        state: url.searchParams.get('state') ?? '',
        iss: ISSUER,
      });
      const getToken = await result;
      expect(await getToken()).toBe('access-token-1');

      // A failed spawn reports on a later tick. Give it time to surface.
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(uncaught).toEqual([]);
      // An opener named by absolute path never reached the real lookup.
      expect(browserGuard.refused).toEqual([]);
    } finally {
      process.off('uncaughtException', onUncaught);
    }
  });
});
