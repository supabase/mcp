#!/usr/bin/env node
// Watches the packages and restarts the --http server when the server's dist
// changes. MCP Apps views (packages/mcp-ui) rebuild on change, and the server
// also watches their built HTML, since it's inlined into the server bundle.
import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const cli = 'packages/mcp-server-supabase/dist/cli.js';
const tsup = join('node_modules', '.bin', 'tsup');
const children = [];

// On Windows, pnpm and tsup are .cmd shims, which Node can only spawn through a
// shell. Their args here are fixed strings, so they're passed as one command
// line (Node warns about unescaped args when an array is combined with `shell`).
// node needs no shell, and its forwarded flags (e.g. --secret-url-template) may
// contain characters cmd.exe would interpret.
const viaShell = (cmd) => process.platform === 'win32' && cmd !== 'node';

function run(cmd, args, cwd) {
  const options = { cwd, stdio: 'inherit' };
  const child = viaShell(cmd)
    ? spawn([cmd, ...args].join(' '), { ...options, shell: true })
    : spawn(cmd, args, options);
  child.on('exit', (code) => shutdown(code ?? 0));
  children.push(child);
}

// On Windows, kill() would only end the cmd.exe wrapper and leave the watcher
// running, so the whole process tree is killed instead.
function kill(child) {
  if (process.platform === 'win32' && child.pid) {
    spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
    });
  } else {
    child.kill();
  }
}

function shutdown(code) {
  for (const child of children) kill(child);
  process.exit(code);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));

if (!existsSync(cli)) {
  if (viaShell('pnpm')) {
    spawnSync('pnpm build', { stdio: 'inherit', shell: true });
  } else {
    spawnSync('pnpm', ['build'], { stdio: 'inherit' });
  }
}

// With no views, `vite build --watch` exits and would stop every watcher.
if (existsSync('packages/mcp-ui/src/views')) {
  run('pnpm', ['build:watch'], 'packages/mcp-ui');
}
run(tsup, ['--watch'], 'packages/mcp-utils');
run(
  tsup,
  ['--watch', '.', '--watch', '../mcp-ui/dist'],
  'packages/mcp-server-supabase'
);
run('node', ['--watch', cli, '--http', ...process.argv.slice(2)]);
