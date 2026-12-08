// The MCP Apps views are built HTML documents that tsup inlines as strings, so
// each document is already a generated artifact with nothing to debug in its
// original form. Keeping a copy of it in the source map of its chunk only
// duplicates the bundle in the published package (about 1.4 MB), so drop the
// content and keep the mappings: stack traces still point at the right lines.
//
// Run after `tsup`. `sources` and `sourcesContent` are parallel arrays, so an
// entry is set to null instead of being removed.

import { readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);
const distDir = path.join(packageRoot, 'dist');

let removedBytes = 0;
let rewrittenMaps = 0;

for (const entry of await readdir(distDir, { recursive: true })) {
  if (!entry.endsWith('.map')) continue;

  const file = path.join(distDir, entry);
  const before = await readFile(file, 'utf8');
  const map = JSON.parse(before);
  const sourcesContent = map.sourcesContent ?? [];

  let changed = false;
  map.sources.forEach((source, index) => {
    if (!source.endsWith('.html') || sourcesContent[index] == null) return;
    sourcesContent[index] = null;
    changed = true;
  });
  if (!changed) continue;

  const after = JSON.stringify(map);
  await writeFile(file, after);
  removedBytes += before.length - after.length;
  rewrittenMaps++;
}

console.log(
  `Pruned generated view HTML from ${rewrittenMaps} source map${
    rewrittenMaps === 1 ? '' : 's'
  } (${(removedBytes / 1024).toFixed(0)} KB)`
);
