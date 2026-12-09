import { defineConfig } from 'vitest/config';
import { serverSourceAliases } from './vite.config';

export default defineConfig({
  esbuild: { jsx: 'automatic' },
  resolve: { alias: serverSourceAliases },
  test: {
    environment: 'happy-dom',
    include: ['src/**/*.test.{ts,tsx}'],
  },
});
