import { defineConfig } from 'tsup';

export default defineConfig([
  {
    entry: [
      'src/index.ts',
      'src/cli.ts',
      'src/platform/index.ts',
      'src/platform/api-platform.ts',
      'src/sql-confirmation.ts',
      'src/apps/telemetry.ts',
    ],
    format: ['cjs', 'esm'],
    outDir: 'dist',
    sourcemap: true,
    dts: true,
    minify: true,
    splitting: true,
    loader: {
      '.sql': 'text',
      '.html': 'text',
    },
  },
]);
