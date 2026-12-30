#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { serveStdio } from '@modelcontextprotocol/server/stdio';

import packageJson from '../package.json' with { type: 'json' };
import { createSupabaseApiPlatform } from './platform/api-platform.js';
import { createSupabaseMcpServer } from './server.js';
import { startLocalHttpEntry } from './transports/local-http-entry.js';
import { appsTelemetryFromEnv, parseList } from './transports/util.js';
import { dashboardUrlForApiUrl, parseFeatureGroups } from './util.js';

const { version } = packageJson;

async function main() {
  const {
    values: {
      ['access-token']: cliAccessToken,
      ['project-ref']: projectId,
      ['read-only']: readOnly,
      ['api-url']: apiUrl,
      ['content-api-url']: cliContentApiUrl,
      ['secret-url-template']: secretUrlTemplate,
      ['version']: showVersion,
      ['features']: cliFeatures,
      ['http']: http,
      ['port']: cliPort,
      ['bind-address']: bindAddress,
      ['allowed-host']: allowedHosts,
      ['skip-elicitations']: cliSkipElicitations,
      ['http-token']: httpToken,
      ['oauth']: oauth,
    },
  } = parseArgs({
    options: {
      ['access-token']: {
        type: 'string',
      },
      ['project-ref']: {
        type: 'string',
      },
      ['read-only']: {
        type: 'boolean',
        default: false,
      },
      ['api-url']: {
        type: 'string',
      },
      ['content-api-url']: {
        type: 'string',
      },
      ['secret-url-template']: {
        type: 'string',
      },
      ['version']: {
        type: 'boolean',
      },
      ['features']: {
        type: 'string',
      },
      ['http']: {
        type: 'boolean',
        default: false,
      },
      ['port']: {
        type: 'string',
        default: '3111',
      },
      ['bind-address']: {
        type: 'string',
      },
      ['allowed-host']: {
        type: 'string',
        multiple: true,
      },
      ['skip-elicitations']: {
        type: 'string',
      },
      ['http-token']: {
        type: 'string',
      },
      ['oauth']: {
        type: 'boolean',
      },
    },
  });

  if (showVersion) {
    console.log(version);
    process.exit(0);
  }

  const httpOnlyFlag = Object.entries({
    'secret-url-template': secretUrlTemplate,
    'bind-address': bindAddress,
    'allowed-host': allowedHosts,
    'skip-elicitations': cliSkipElicitations,
    'http-token': httpToken,
    oauth,
  }).find(([, value]) => value !== undefined)?.[0];
  if (httpOnlyFlag && !http) {
    console.error(`--${httpOnlyFlag} requires --http.`);
    process.exitCode = 1;
    return;
  }
  if (http && projectId !== undefined) {
    console.error(
      '--project-ref is not supported with --http. Set project_ref in the URL instead, e.g. /mcp?project_ref=<project-ref>.'
    );
    process.exitCode = 1;
    return;
  }
  if (http && readOnly) {
    console.error(
      '--read-only is not supported with --http. Set read_only in the URL instead, e.g. /mcp?read_only=true.'
    );
    process.exitCode = 1;
    return;
  }

  const features = cliFeatures ? parseList(cliFeatures) : undefined;

  const contentApiUrl =
    cliContentApiUrl ?? process.env.SUPABASE_CONTENT_API_URL;
  const appsTelemetry = appsTelemetryFromEnv(process.env);

  const accessToken = cliAccessToken ?? process.env.SUPABASE_ACCESS_TOKEN;

  if (http) {
    try {
      // The entry checks its flags before the first call, so a bad flag fails
      // before any sign-in. The import is here so stdio does not load the OAuth client.
      let session: Promise<() => Promise<string>> | undefined;
      const tokenSource = oauth
        ? async () => {
            session ??= import('./transports/oauth-client.js').then(
              ({ login }) => {
                // The hosted MCP server's OAuth discovery points at the matching Management API.
                const mcpUrl = new URL(apiUrl ?? 'https://api.supabase.com');
                mcpUrl.host = mcpUrl.host.replace(/^api\./, 'mcp.');
                return login(`${mcpUrl.origin}/mcp`);
              }
            );
            return (await session)();
          }
        : undefined;
      if (oauth && !cliAccessToken && process.env.SUPABASE_ACCESS_TOKEN) {
        console.error('--oauth is set, so SUPABASE_ACCESS_TOKEN is ignored.');
      }
      const entry = await startLocalHttpEntry({
        port: Number(cliPort),
        bindAddress,
        allowedHosts,
        features,
        skipElicitations:
          cliSkipElicitations === undefined
            ? undefined
            : parseList(cliSkipElicitations),
        httpToken,
        // OAuth mode ignores SUPABASE_ACCESS_TOKEN, so only the explicit flag conflicts.
        accessToken: oauth ? cliAccessToken : accessToken,
        tokenSource,
        apiUrl,
        contentApiUrl,
        secretUrlTemplate,
        appsTelemetry,
      });
      console.error(`Supabase MCP server listening on ${entry.url}`);
    } catch (error) {
      console.error(error);
      process.exitCode = 1;
    }
    return;
  }

  if (!accessToken) {
    console.error(
      'Please provide a personal access token (PAT) with the --access-token flag or set the SUPABASE_ACCESS_TOKEN environment variable'
    );
    process.exit(1);
  }

  const platform = createSupabaseApiPlatform({
    accessToken,
    apiUrl,
  });

  if (features) {
    parseFeatureGroups(platform, features);
  }

  // `serveStdio` reports transport startup and out-of-band wire errors only
  // through `onerror`, and swallows them otherwise, so this keeps the stderr
  // output the previous awaited `server.connect()` got from `main().catch`.
  serveStdio(
    () =>
      createSupabaseMcpServer({
        platform,
        projectId,
        readOnly,
        features,
        contentApiUrl,
        dashboardUrl: dashboardUrlForApiUrl(apiUrl),
        appsTelemetry,
      }),
    { onerror: console.error }
  );
}

main().catch(console.error);
