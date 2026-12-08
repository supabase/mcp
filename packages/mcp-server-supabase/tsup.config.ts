import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: [
      'src/index.ts',
      'src/cli.ts',
      'src/platform/index.ts',
      'src/platform/api-platform.ts',
      'src/sql-confirmation.ts',
    ],
    format: ['cjs', 'esm'],
    outDir: 'dist',
    sourcemap: true,
    dts: true,
    minify: true,
    // The MCP Apps views are imported dynamically (src/resources/view-html.ts);
    // splitting keeps each document in its own chunk, so a server that never
    // reads a view never parses it.
    splitting: true,
    loader: {
      '.sql': 'text',
      '.html': 'text',
    },
  },
]);
