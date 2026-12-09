import { existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { Features } from 'lightningcss';
import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

/**
 * `vite build --app` builds each folder in `src/views/` into
 * `dist/src/views/<view>/index.html`. Each view is its own build environment, because
 * `vite-plugin-singlefile` only supports one entry per build.
 */
const views = existsSync('src/views') ? readdirSync('src/views') : [];

// Environment names can't contain `-`.
const envName = (view: string) => view.replaceAll('-', '_');

/**
 * Server source the views import at runtime, bundled into each view (see the
 * `paths` in `tsconfig.json`). `vitest.config.ts` uses these too.
 */
export const serverSourceAliases = {
  '@supabase/mcp-server-supabase/apps-meta-keys': fileURLToPath(
    new URL('../mcp-server-supabase/src/apps/meta-keys.ts', import.meta.url)
  ),
  '@supabase/mcp-server-supabase/apps-telemetry-config': fileURLToPath(
    new URL(
      '../mcp-server-supabase/src/apps/telemetry-config.ts',
      import.meta.url
    )
  ),
};

export default defineConfig({
  plugins: [react(), viteSingleFile()],
  resolve: { alias: serverSourceAliases },
  css: {
    // The minifier (lightningcss) would otherwise rewrite `light-dark()` into a
    // `prefers-color-scheme` polyfill, which ignores the theme the host sets
    // (`color-scheme` on <html>): a dark host on a light OS would get light
    // colours.
    lightningcss: { exclude: Features.LightDark },
  },
  environments: Object.fromEntries(
    views.map((view) => [
      envName(view),
      {
        consumer: 'client',
        build: {
          // Shared by every view, so no environment may clear it.
          outDir: 'dist',
          emptyOutDir: false,
          rollupOptions: { input: `src/views/${view}/index.html` },
        },
      },
    ])
  ),
  builder: {
    buildApp: async (builder) => {
      for (const view of views) {
        await builder.build(builder.environments[envName(view)]!);
      }
      // With no views, Vite falls back to building a root index.html.
      // https://github.com/vitejs/vite/blob/v8.3.8/packages/vite/src/node/build.ts#L1887-L1896
      if (views.length === 0) builder.environments.client!.isBuilt = true;
    },
  },
});
