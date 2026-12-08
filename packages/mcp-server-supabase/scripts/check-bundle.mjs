// Guards the packaging side of the MCP Apps views after `tsup`:
//
// - each view document is inlined once per module format, in its own chunk,
// - every view chunk is reached through a dynamic import, so a server without
//   apps never parses a view,
// - no view document is inlined into an entry chunk or a shared chunk,
// - no source map keeps a copy of a view document,
// - the size of the published `dist` is reported, to make regressions visible.
//
// The views still have to be served correctly end to end; `pnpm
// test:packed-platform-consumer` reads them from a real npm install.

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..'
);
const distDir = path.join(packageRoot, 'dist');
const views = ['create-branch', 'create-project', 'show-issues'];
const html = /<!doctype html>/i;

const files = new Map();
for (const file of await readdir(distDir, { recursive: true })) {
  if (!/\.(?:js|cjs|map)$/.test(file)) continue;
  files.set(file, await readFile(path.join(distDir, file), 'utf8'));
}
assert.ok(files.size > 0, 'dist is empty; run `tsup` first');

const bundles = [...files].filter(([file]) => !file.endsWith('.map'));
const inlined = bundles
  .filter(([, content]) => html.test(content))
  .map(([file]) => file);

// The views, and nothing else, may inline a document.
for (const file of inlined) {
  assert.match(
    file,
    new RegExp(`^(?:${views.join('|')})-[A-Z0-9]+\\.(?:js|cjs)$`),
    `${file} inlines a view document; views belong in a lazily imported chunk`
  );
}

for (const view of views) {
  for (const extension of ['.js', '.cjs']) {
    const chunks = inlined.filter(
      (file) => file.startsWith(`${view}-`) && file.endsWith(extension)
    );
    assert.equal(
      chunks.length,
      1,
      `${view}${extension}: expected one chunk, found ${
        chunks.length === 0 ? 'none' : chunks.join(', ')
      }`
    );

    // The chunk has to be imported, or the view can never be served.
    const chunk = chunks[0];
    const specifier = `./${path.basename(chunk, extension)}${extension}`;
    const importers = bundles.filter(
      ([file, content]) =>
        file.endsWith(extension) &&
        file !== chunk &&
        content.includes(specifier)
    );
    assert.ok(
      importers.length > 0,
      `${chunk} is not imported by any ${extension} chunk`
    );
  }
}

for (const [file, content] of files) {
  if (!file.endsWith('.map')) continue;
  const map = JSON.parse(content);
  const embedded = (map.sourcesContent ?? []).filter((source) =>
    source ? html.test(source) : false
  );
  assert.equal(embedded.length, 0, `${file} still embeds a view document`);
}

const sizes = { bundle: 0, map: 0 };
for (const [file, content] of files) {
  sizes[file.endsWith('.map') ? 'map' : 'bundle'] += Buffer.byteLength(content);
}
const kb = (bytes) => `${(bytes / 1024).toFixed(0)} KB`;

console.log(
  `Checked ${inlined.length} view chunks: ${kb(sizes.bundle)} of JS and ${kb(
    sizes.map
  )} of source maps (${kb(sizes.bundle + sizes.map)} total)`
);
