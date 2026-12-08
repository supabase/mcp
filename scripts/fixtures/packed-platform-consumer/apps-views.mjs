// Reads the MCP Apps views from the published tarball, over a real MCP
// connection. The views are lazily imported chunks of the package, so this
// proves the chunks are published, reachable from both entries and served as
// self-contained HTML.

import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import {
  Client,
  StreamableHTTPClientTransport,
} from '@modelcontextprotocol/client';
import {
  CREATE_BRANCH_UI_URI,
  CREATE_PROJECT_UI_URI,
  SHOW_ISSUES_UI_URI,
  createSupabaseMcpHandler,
} from '@supabase/mcp-server-supabase';

// https://blog.modelcontextprotocol.io/posts/2026-07-28-release-candidate/
const MODERN_PROTOCOL_VERSION = '2026-07-28';
// MCP Apps extension identifiers, from @modelcontextprotocol/ext-apps.
const APPS_EXTENSION_ID = 'io.modelcontextprotocol/ui';
const APPS_MIME_TYPE = 'text/html;profile=mcp-app';

const VIEW_URIS = [
  CREATE_PROJECT_UI_URI,
  CREATE_BRANCH_UI_URI,
  SHOW_ISSUES_UI_URI,
];

// The views are only listed for the feature groups they belong to.
const unused = () => Promise.reject(new Error('unexpected platform call'));

export async function readViews(createHandler = createSupabaseMcpHandler) {
  const handler = createHandler({
    experimentalApps: true,
    platform: {
      account: { listOrganizations: unused },
      branching: { createBranch: unused },
      debugging: { getLogs: unused },
    },
  });
  const transport = new StreamableHTTPClientTransport(
    new URL('http://packed-platform-consumer-fixture.invalid/mcp'),
    { fetch: (url, init) => handler.fetch(new Request(url, init)) }
  );
  const client = new Client(
    { name: 'PRIVATE_CLIENT_NAME', version: '0.0.0' },
    {
      capabilities: {
        extensions: { [APPS_EXTENSION_ID]: { mimeTypes: [APPS_MIME_TYPE] } },
      },
      versionNegotiation: { mode: { pin: MODERN_PROTOCOL_VERSION } },
    }
  );

  try {
    await client.connect(transport);

    const { resources } = await client.listResources();
    const listed = resources
      .map((resource) => resource.uri)
      .filter((uri) => uri.startsWith('ui://'))
      .sort();
    assert.deepEqual(listed, [...VIEW_URIS].sort());

    const documents = new Map();
    for (const uri of VIEW_URIS) {
      const { contents } = await client.readResource({ uri });
      assert.equal(contents.length, 1, `${uri}: expected one content`);
      const [content] = contents;
      assert.equal(content.mimeType, APPS_MIME_TYPE, uri);
      const html = content.text ?? '';
      assert.match(html, /^<!doctype html>/i, uri);
      // Built by vite-plugin-singlefile: scripts and styles are inlined.
      assert.match(html, /<script type="module"(?:\s|>)/, uri);
      assert.doesNotMatch(html, /<script[^>]*\ssrc=/, uri);
      // A view is a whole React app, not a stub.
      assert.ok(html.length > 100_000, `${uri}: ${html.length} characters`);

      // Repeated reads serve the same document.
      const again = await client.readResource({ uri });
      assert.equal(again.contents[0]?.text, html, `${uri}: read twice`);

      documents.set(uri, html);
    }
    assert.equal(
      new Set(documents.values()).size,
      VIEW_URIS.length,
      'two views served the same document'
    );
    return documents.size;
  } finally {
    await client.close();
    await handler.close();
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  console.log(`APPS_VIEWS_OK views=${await readViews()}`);
}
