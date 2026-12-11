import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { isIPv6 } from 'node:net';
import { toNodeHandler } from '@modelcontextprotocol/node';
import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  createMcpHandler,
  hostHeaderValidationResponse,
  type Implementation,
  isJSONRPCNotification,
  isJSONRPCRequest,
  isSpecType,
  localhostAllowedHostnames,
  originValidationResponse,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server';
import { z } from 'zod/v4';

import { createSupabaseApiPlatform } from '../platform/api-platform.js';
import {
  createSupabaseMcpServer,
  type SupabaseMcpServerOptions,
} from '../server.js';
import { assertValidConnectUrlTemplate } from '../tools/secret-tools.js';
import { CURRENT_ELICITATION_TOOLS, featureGroupSchema } from '../types.js';
import { dashboardUrlForApiUrl, parseFeatureGroups } from '../util.js';
import { parseList } from './util.js';

export type LocalHttpEntryOptions = {
  port: number;
  /** Defaults to loopback. Any other address requires `httpToken`. */
  bindAddress?: string;
  /** Host header names accepted besides localhost. */
  allowedHosts?: string[];
  /** Fixes the feature groups for every request. */
  features?: string[];
  /** Fixes the skipped elicitations for every request. */
  skipElicitations?: string[];
  /**
   * Bearer token clients must send. The API is then called with `accessToken`
   * or the `tokenSource` value.
   */
  httpToken?: string;
  accessToken?: string;
  /** OAuth mode. Supplies the API token for every request. */
  tokenSource?: () => Promise<string>;
  apiUrl?: string;
  contentApiUrl?: string;
  secretUrlTemplate?: string;
  appsTelemetry?: SupabaseMcpServerOptions['appsTelemetry'];
  log?: (line: string) => void;
};

const LOOPBACK_ADDRESSES = ['127.0.0.1', '::1', 'localhost'];

const skipElicitationsSchema = z.array(z.enum(CURRENT_ELICITATION_TOOLS));

// https://supabase.com/docs/guides/ai-tools/mcp#configuration-options
const querySchema = z.object({
  project_ref: z.string().optional(),
  read_only: z.stringbool().default(false),
  experimental_apps: z.stringbool().default(false),
  openai_plugin_extensions: z.stringbool().default(false),
  features: z
    .string()
    .transform((value) => parseList(value))
    .optional(),
  skip_elicitations: z
    .string()
    .transform((value) => parseList(value))
    .optional()
    .pipe(skipElicitationsSchema.optional()),
});

/** e.g. `tools/call create_branch  claude-code/2.1.260  (2026-07-28)` */
export function describeRequest(body: unknown): string {
  const messages: unknown[] = Array.isArray(body) ? body : [body];
  let client: Implementation | undefined;
  let method: string | undefined;
  let protocolVersion: string | undefined;
  let elicitation: string | undefined;
  for (const message of messages) {
    if (!isJSONRPCRequest(message) && !isJSONRPCNotification(message)) continue;
    method ??= isSpecType.CallToolRequest(message)
      ? `${message.method} ${message.params.name}`
      : message.method;
    const meta = message.params?._meta;
    const metaClient = meta?.[CLIENT_INFO_META_KEY];
    if (isSpecType.Implementation(metaClient)) client ??= metaClient;
    const metaVersion = meta?.[PROTOCOL_VERSION_META_KEY];
    if (typeof metaVersion === 'string') protocolVersion ??= metaVersion;
    if (isSpecType.InitializeRequest(message)) {
      client ??= message.params.clientInfo;
      protocolVersion ??= message.params.protocolVersion;
      elicitation ??=
        JSON.stringify(message.params.capabilities.elicitation) ?? 'absent';
    } else if (
      isSpecType.CallToolRequest(message) &&
      (message.params.name === 'create_edge_function_secret' ||
        (CURRENT_ELICITATION_TOOLS as readonly string[]).includes(
          message.params.name
        ))
    ) {
      const capabilities = meta?.[CLIENT_CAPABILITIES_META_KEY] as
        | { elicitation?: unknown }
        | undefined;
      elicitation ??= JSON.stringify(capabilities?.elicitation) ?? 'absent';
    }
  }
  const name = client
    ? [client.name, client.version].filter(Boolean).join('/')
    : 'unknown';
  const description = [
    (method ?? 'unknown').padEnd(28),
    name.padEnd(24),
    `(${protocolVersion ?? 'legacy'})`,
  ].join('  ');
  return elicitation === undefined
    ? description
    : `${description}  elicitation=${elicitation}`;
}

export async function startLocalHttpEntry({
  port,
  bindAddress = '127.0.0.1',
  allowedHosts = [],
  features: startupFeatures,
  skipElicitations: startupSkips,
  httpToken,
  accessToken: startupAccessToken,
  tokenSource,
  apiUrl,
  contentApiUrl,
  secretUrlTemplate,
  appsTelemetry,
  log = (line) =>
    console.error(`[${new Date().toLocaleTimeString('en-GB')}] ${line}`),
}: LocalHttpEntryOptions) {
  if (tokenSource && startupAccessToken) {
    throw new Error('Use --oauth or --access-token, not both.');
  }
  let httpTokenDigest: Buffer | undefined;
  if (httpToken !== undefined) {
    if (!httpToken || !(startupAccessToken || tokenSource)) {
      throw new Error(
        'A non-empty --http-token requires --access-token, SUPABASE_ACCESS_TOKEN or --oauth.'
      );
    }
    httpTokenDigest = sha256(httpToken);
  }
  if (!httpTokenDigest && !LOOPBACK_ADDRESSES.includes(bindAddress)) {
    throw new Error('A non-loopback --bind-address requires --http-token.');
  }
  // Without --http-token, OAuth mode asks the caller for no secret, so it
  // only runs with the default Host names.
  const ungatedOAuth = tokenSource !== undefined && !httpTokenDigest;
  if (ungatedOAuth && allowedHosts.length > 0) {
    throw new Error('--oauth with --allowed-host requires --http-token.');
  }
  if (startupFeatures) z.array(featureGroupSchema).parse(startupFeatures);
  const fixedSkips = startupSkips && skipElicitationsSchema.parse(startupSkips);
  const dashboardUrl = dashboardUrlForApiUrl(apiUrl);
  if (secretUrlTemplate === undefined) {
    switch (new URL(apiUrl ?? 'https://api.supabase.com').origin) {
      case 'https://api.supabase.com':
      case 'https://api.supabase.green':
        secretUrlTemplate = `${dashboardUrl}/mcp/secrets?ref={ref}&name={name}`;
        break;
      default:
        throw new Error(
          'A custom --api-url requires an explicit --secret-url-template.'
        );
    }
  }
  assertValidConnectUrlTemplate(secretUrlTemplate);
  const secretCollection = { connectUrlTemplate: secretUrlTemplate };
  // Every flag is checked by now, so a bad one fails before any sign-in. A
  // failed sign-in stops the start.
  if (tokenSource) await tokenSource();
  const requestStateKey = randomBytes(32);
  // OAuth tokens refresh, so the principal is a per-process value instead of a token hash.
  const processPrincipal = randomBytes(16).toString('hex');
  const allowedHostnames = [...localhostAllowedHostnames(), ...allowedHosts];

  const server = createServer(
    toNodeHandler(
      {
        fetch: async (request) => {
          const rejected =
            hostHeaderValidationResponse(request, allowedHostnames) ??
            // A web page could otherwise call ungated OAuth mode with no secret.
            (ungatedOAuth ? originValidationResponse(request, []) : undefined);
          if (rejected) return rejected;

          const bearer = request.headers
            .get('authorization')
            ?.match(/^Bearer (.+)$/i)?.[1];
          if (!ungatedOAuth) {
            if (!bearer) {
              return Response.json(
                { error: 'missing bearer token' },
                { status: 401 }
              );
            }
            if (
              httpTokenDigest &&
              !timingSafeEqual(sha256(bearer), httpTokenDigest)
            ) {
              return Response.json(
                { error: 'invalid bearer token' },
                { status: 401 }
              );
            }
          }
          let accessToken = httpTokenDigest ? startupAccessToken : bearer;
          if (tokenSource) {
            accessToken = await tokenSource().catch((error) => {
              console.error(error instanceof Error ? error.message : error);
              return undefined;
            });
            if (!accessToken) {
              return Response.json(
                {
                  error:
                    'The Supabase sign-in is not available. Restart the server with --oauth to sign in again.',
                },
                { status: 401 }
              );
            }
          }
          if (!accessToken) {
            return Response.json(
              { error: 'missing bearer token' },
              { status: 401 }
            );
          }

          const url = new URL(request.url);
          for (const [name, fixed] of [
            ['features', startupFeatures],
            ['skip_elicitations', fixedSkips],
          ] as const) {
            if (fixed && url.searchParams.has(name)) {
              return Response.json(
                { error: `${name} is fixed at startup` },
                { status: 400 }
              );
            }
          }
          // Hosted query parsing turns repeated or bracketed skips into
          // non-string values. Reject those before flattening query parameters.
          let skipCount = 0;
          for (const key of url.searchParams.keys()) {
            if (key === 'skip_elicitations') skipCount++;
            if (skipCount > 1 || /^skip_elicitations\[[^[\]]*\]/.test(key)) {
              return Response.json(
                { error: 'skip_elicitations must be a single CSV string' },
                { status: 400 }
              );
            }
          }
          const query = querySchema.safeParse(
            Object.fromEntries(url.searchParams)
          );
          if (!query.success) {
            return Response.json(
              { error: z.prettifyError(query.error) },
              { status: 400 }
            );
          }
          const {
            project_ref: projectId,
            read_only: readOnly,
            experimental_apps: experimentalApps,
            openai_plugin_extensions: openaiPluginExtensions,
            features: queryFeatures,
            skip_elicitations: querySkips,
          } = query.data;
          const features = startupFeatures ?? queryFeatures;
          const skipElicitations = fixedSkips ?? querySkips;

          log(
            describeRequest(
              await request
                .clone()
                .json()
                .catch(() => undefined)
            )
          );

          const platform = createSupabaseApiPlatform({ accessToken, apiUrl });
          if (features) parseFeatureGroups(platform, features);
          const handler = createMcpHandler(
            () =>
              createSupabaseMcpServer({
                platform,
                projectId,
                readOnly,
                features,
                experimentalApps,
                openaiPluginExtensions,
                contentApiUrl,
                dashboardUrl,
                appsTelemetry,
                elicitation: {
                  requestState: {
                    key: requestStateKey,
                    // One process can serve several PATs, so the principal is the token's hash.
                    principal: tokenSource
                      ? processPrincipal
                      : createHash('sha256').update(accessToken).digest('hex'),
                  },
                  confirmation: {
                    enabledTools: CURRENT_ELICITATION_TOOLS.filter(
                      (tool) => !skipElicitations?.includes(tool)
                    ),
                    ttlSeconds: 600,
                  },
                  secretCollection: secretCollection && {
                    ...secretCollection,
                    ttlSeconds: 120,
                  },
                },
              }),
            { legacy: 'stateless', onerror: console.error }
          );
          request.signal.addEventListener('abort', () => handler.close(), {
            once: true,
          });
          return handler.fetch(request);
        },
      },
      { onerror: console.error }
    )
  );

  server.listen(port, bindAddress);
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') {
    throw new Error('expected a TCP address');
  }

  return {
    url: `http://${urlHost(bindAddress)}:${address.port}/mcp`,
    close: async () => {
      server.close();
      server.closeAllConnections();
      await once(server, 'close');
    },
  };
}

export type LocalHttpEntry = Awaited<ReturnType<typeof startLocalHttpEntry>>;

function sha256(value: string) {
  return createHash('sha256').update(value).digest();
}

/** Wildcard binds are reachable on loopback. */
function urlHost(bindAddress: string) {
  if (bindAddress === '0.0.0.0' || bindAddress === '::') return '127.0.0.1';
  return isIPv6(bindAddress) ? `[${bindAddress}]` : bindAddress;
}
