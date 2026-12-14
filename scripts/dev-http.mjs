#!/usr/bin/env node
// Watches the packages and restarts the --http server when the server's dist
// changes. MCP Apps views (packages/mcp-ui) rebuild on change, and the server
// also watches their built HTML, since it's inlined into the server bundle.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const cli = 'packages/mcp-server-supabase/dist/cli.js';
const children = [];

// On Windows, `pnpm` (via npm/Corepack) and `node_modules/.bin/tsup` are
// `.cmd` shims, which spawn() cannot start without a shell (ENOENT/EINVAL).
// Their arguments here are fixed strings, so pass a single command line to
// avoid Node's DEP0190 warning for args arrays combined with `shell: true`.
// `node` stays shell-free: its forwarded flags may contain characters that
// cmd.exe would interpret.
const viaShell = (cmd) => process.platform === 'win32' && cmd !== 'node';

function run(cmd, args, cwd) {
  const options = { cwd, stdio: 'inherit' };
  const child = viaShell(cmd)
    ? spawn([cmd, ...args].join(' '), { ...options, shell: true })
    : spawn(cmd, args, options);
  child.on('exit', (code) => shutdown(code ?? 0));
  children.push(child);
}

function shutdown(code) {
  for (const child of children) child.kill();
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

if (!existsSync(cli)) {
  if (viaShell('pnpm')) spawnSync('pnpm build', { stdio: 'inherit', shell: true });
  else spawnSync('pnpm', ['build'], { stdio: 'inherit' });
}

// With no views, `vite build --watch` exits and would stop every watcher.
if (existsSync('packages/mcp-ui/src/views')) {
  run('pnpm', ['build:watch'], 'packages/mcp-ui');
}
run('node_modules/.bin/tsup', ['--watch'], 'packages/mcp-utils');
run(
  'node_modules/.bin/tsup',
  ['--watch', '.', '--watch', '../mcp-ui/dist'],
  'packages/mcp-server-supabase'
);
run('node', ['--watch', cli, '--http', ...process.argv.slice(2)]);
