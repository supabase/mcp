import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { pack } from 'tar-stream';
import { AGENT_SKILLS_INDEX_URL } from './constants.js';

export async function buildTarball(
  files: Record<string, string | Uint8Array>
): Promise<Buffer> {
  const tarPack = pack();

  for (const [path, contents] of Object.entries(files)) {
    tarPack.entry(
      { name: path },
      typeof contents === 'string' ? contents : Buffer.from(contents)
    );
  }
  tarPack.finalize();

  const chunks: Buffer[] = [];
  for await (const chunk of tarPack) {
    chunks.push(chunk as Buffer);
  }

  return gzipSync(Buffer.concat(chunks));
}

export function sha256(buffer: Buffer): string {
  return `sha256:${createHash('sha256').update(buffer).digest('hex')}`;
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

export function binaryResponse(body: Buffer): Response {
  return new Response(new Uint8Array(body), { status: 200 });
}

export function skillMd(name: string, description = name, body = ''): string {
  return `---\nname: ${name}\ndescription: ${description}\n---\n${body ? `\n${body}` : ''}`;
}

export type IndexEntryInput = {
  name: string;
  tarball: Buffer;
  description?: string;
  url?: string;
  digest?: string;
};

/** Builds a fake fetch serving an index.json and each entry's archive tarball. */
export function createIndexFetch(
  entries: IndexEntryInput[],
  indexUrl = AGENT_SKILLS_INDEX_URL
): typeof fetch {
  const routes: Record<string, () => Response> = {
    [indexUrl]: () =>
      jsonResponse({
        skills: entries.map((entry) => ({
          name: entry.name,
          type: 'archive',
          description: entry.description ?? entry.name,
          url: entry.url ?? `https://example.com/${entry.name}.tar.gz`,
          digest: entry.digest ?? sha256(entry.tarball),
        })),
      }),
  };
  for (const entry of entries) {
    const url = entry.url ?? `https://example.com/${entry.name}.tar.gz`;
    routes[url] = () => binaryResponse(entry.tarball);
  }
  return createFakeFetch(routes);
}

/** A minimal fetch-compatible stub backed by an in-memory URL -> body map. */
export function createFakeFetch(
  routes: Record<string, () => Promise<Response> | Response>
): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = typeof input === 'string' ? input : input.toString();
    const handler = routes[url];
    if (!handler) {
      throw new Error(`unexpected fetch to ${url}`);
    }
    return handler();
  }) as typeof fetch;
}
