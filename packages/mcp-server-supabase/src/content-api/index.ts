import { ToolCallerError } from '@supabase/mcp-utils';
import { z } from 'zod/v4';
import { GraphQLClient } from './graphql.js';

const MAX_RESPONSE_BYTES = 1_000_000;
const REQUEST_TIMEOUT_MS = 10_000;
const KB_SEARCH_TIMEOUT_MS = 500;

const searchResults = z.array(
  z
    .object({
      slug: z.string().regex(/^[\w-]+(?:\/[\w-][\w.-]*)*$/),
      page_title: z.string(),
      heading: z.string().nullish(),
    })
    .nullable()
    .catch(null)
);

const kbResults = z.array(
  z
    .object({
      href: z.string(),
      title: z.string(),
      heading: z.string().nullish(),
    })
    .nullable()
    .catch(null)
);

// Only expose read paths that the docs site serves as Markdown or SDK crawler HTML.
const guidePath = /^guides(?:\/[\w-]+)+$/;
const kbPath = /^kb(?:\/[\w-]+)+$/;
const sdkPath =
  /^reference\/(javascript|dart|python|kotlin|swift|csharp|server|middleware|tanstack_db)\/[\w-]+$/;

async function fetchText(
  url: URL,
  mediaType: string,
  signal: AbortSignal,
  headers: Record<string, string>
) {
  function unavailable(): never {
    signal.throwIfAborted();
    throw new Error('Could not reach Supabase documentation.');
  }

  const controller = new AbortController();
  const response = await fetch(url, {
    headers: { ...headers, Accept: mediaType },
    redirect: 'manual',
    signal: AbortSignal.any([
      signal,
      controller.signal,
      AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    ]),
  }).catch(unavailable);

  if (
    !response.ok ||
    !response.body ||
    response.headers.get('content-type')?.split(';')[0] !== mediaType
  ) {
    controller.abort();
    if (mediaType === 'application/json') {
      throw new Error('Could not load Supabase documentation search results.');
    }
    if (
      response.status === 404 ||
      (response.headers.has('location') &&
        response.status >= 300 &&
        response.status < 400)
    ) {
      throw new ToolCallerError(
        'Page not found. Search again for a current path.'
      );
    }
    throw new Error('Could not load Supabase documentation.');
  }

  const decoder = new TextDecoder();
  let bytes = 0;
  let text = '';
  const reader = response.body.getReader();
  while (true) {
    const { done, value: chunk } = await reader.read().catch(unavailable);
    if (done) break;
    signal.throwIfAborted();
    bytes += chunk.byteLength;
    if (bytes > MAX_RESPONSE_BYTES) {
      controller.abort();
      throw new Error('Documentation response is too large.');
    }
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('Unexpected documentation search response.');
  }
}

export function createContentApiClient(url: string, initialUserAgent: string) {
  const headers = { 'User-Agent': initialUserAgent };
  const graphql = new GraphQLClient({ url, headers });
  // The Content API lives at <docs>/api/graphql, including on custom hosts.
  const graphqlUrl = new URL(url);
  graphqlUrl.pathname = graphqlUrl.pathname.replace(/\/$/, '');
  const docs = new URL('../', graphqlUrl);
  const kb = new URL('../kb/', docs);

  const kbPrefixes = [kb.href, 'https://supabase.com/kb/'];

  async function searchKb(params: URLSearchParams, signal: AbortSignal) {
    const endpoint = new URL('api/search', kb);
    endpoint.search = params.toString();
    const kbSignal = AbortSignal.any([
      signal,
      AbortSignal.timeout(KB_SEARCH_TIMEOUT_MS),
    ]);
    const text = await fetchText(
      endpoint,
      'application/json',
      kbSignal,
      headers
    );
    return kbResults.parse(parseJson(text)).flatMap((row) => {
      if (!row) return [];
      const { title, heading, href } = row;
      // The KB API also emits production links on preview deployments.
      const prefix = kbPrefixes.find((base) => href.startsWith(base));
      if (!prefix) return [];
      const path = 'kb/' + href.slice(prefix.length);
      if (!kbPath.test(path)) return [];
      return [
        { title, heading: heading === title ? undefined : heading, path, href },
      ];
    });
  }

  return {
    graphql,
    setUserAgent(userAgent: string) {
      headers['User-Agent'] = userAgent;
    },
    async search(query: string, limit: number, signal: AbortSignal) {
      const endpoint = new URL('api/search_v2', docs);
      endpoint.searchParams.set('q', query);
      endpoint.searchParams.set('limit', String(limit));
      const [text, kbMatches] = await Promise.all([
        fetchText(endpoint, 'application/json', signal, headers),
        searchKb(endpoint.searchParams, signal).catch(() => {
          signal.throwIfAborted();
          return [];
        }),
      ]);
      const rows = searchResults.safeParse(parseJson(text));
      if (
        !rows.success ||
        (rows.data.length && rows.data.every((row) => !row))
      ) {
        throw new Error('Unexpected documentation search response.');
      }

      const docsMatches = rows.data
        .filter((row) => row !== null)
        .slice(0, limit)
        .map(({ slug, page_title, heading }) => ({
          title: page_title,
          heading: heading === page_title ? undefined : heading,
          path: guidePath.test(slug) || sdkPath.test(slug) ? slug : undefined,
          href: new URL(slug, docs).href,
        }));
      // Alternate sources without assuming their scores are calibrated.
      const results = [];
      for (let i = 0; i < limit; i++) {
        if (docsMatches[i]) results.push(docsMatches[i]);
        if (kbMatches[i]) results.push(kbMatches[i]);
      }
      return results.slice(0, limit);
    },
    async read(path: string, signal: AbortSignal) {
      if (kbPath.test(path)) {
        return fetchText(
          new URL('markdown/' + path.slice('kb/'.length) + '.md', kb),
          'text/markdown',
          signal,
          headers
        );
      }
      if (guidePath.test(path)) {
        return fetchText(
          new URL(path + '.md', docs),
          'text/markdown',
          signal,
          headers
        );
      }
      if (!sdkPath.test(path)) {
        throw new ToolCallerError('Use a path returned by search_docs.');
      }

      // SDK references have no per-method Markdown yet. The crawler puts
      // the selected method after the library navigation.
      const html = await fetchText(new URL(path, docs), 'text/html', signal, {
        'User-Agent': headers['User-Agent'] + ' Supabase-MCP-Bot/1.0',
      });
      const start = html.indexOf('</nav>');
      const end = html.lastIndexOf('</body>');
      const method = html.slice(start + '</nav>'.length, end).trim();
      if (start < 0 || end < 0 || !method.startsWith('<h1>')) {
        throw new Error('Unexpected SDK reference page.');
      }
      return method;
    },
  };
}

export type ContentApiClient = ReturnType<typeof createContentApiClient>;
