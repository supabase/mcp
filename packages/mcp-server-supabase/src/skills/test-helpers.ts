import { createHash } from 'node:crypto';
import { buffer } from 'node:stream/consumers';
import { gzipSync } from 'node:zlib';
import { pack } from 'tar-stream';
import { vi } from 'vitest';
import { AGENT_SKILLS_INDEX_URL } from './provider.js';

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
  return gzipSync(await buffer(tarPack));
}

export function sha256(bytes: Uint8Array): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

export function skillMd(name: string, body = ''): string {
  return `---\nname: ${name}\ndescription: The ${name} skill.\n---\n${body}`;
}

export type IndexEntryInput = {
  name: string;
  tarball: Buffer;
  /** Overrides the digest published in the index. */
  digest?: string;
};

export const archiveUrl = (name: string) =>
  `https://example.com/${name}.tar.gz`;

/**
 * Fake fetch serving an index.json and each entry's archive. `entries` is read
 * on every call, so tests can mutate it to publish a new release.
 */
export function createIndexFetch(entries: IndexEntryInput[]) {
  return vi.fn<typeof fetch>(async (input) => {
    const url = String(input);
    if (url === AGENT_SKILLS_INDEX_URL) {
      return Response.json({
        skills: entries.map((entry) => ({
          name: entry.name,
          type: 'archive',
          description: entry.name,
          url: archiveUrl(entry.name),
          digest: entry.digest ?? sha256(entry.tarball),
        })),
      });
    }
    const entry = entries.find(({ name }) => archiveUrl(name) === url);
    return entry
      ? new Response(new Uint8Array(entry.tarball))
      : new Response(null, { status: 404 });
  });
}
