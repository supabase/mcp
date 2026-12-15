#!/usr/bin/env node
/**
 * Validate the MCP tool manifest before it reaches a model.
 *
 * Root cause: every tool name/description in this repo is shipped straight into
 * an LLM's tool list. A duplicate name, an empty description, a placeholder
 * ("TODO", "TBD") or a missing readOnlyHint does not fail a build - it fails at
 * runtime as a wrong tool call, and nothing in CI catches it.
 *
 * This is intentionally dependency-free and read-only: it parses registration
 * calls from source text rather than importing server modules (which need env
 * vars, network and a Supabase project).
 *
 * Usage:
 *   node scripts/validate-tool-manifest.mjs
 *   node scripts/validate-tool-manifest.mjs --root packages --json
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(fileURLToPath(new URL('.', import.meta.url)), '..');
const ROOT_FLAG = process.argv.indexOf('--root');
const ROOT = join(REPO, ROOT_FLAG > -1 ? process.argv[ROOT_FLAG + 1] : 'packages');
const AS_JSON = process.argv.includes('--json');

const NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
const PLACEHOLDER = /\b(TODO|TBD|FIXME|lorem ipsum|placeholder|coming soon)\b/i;
const STR_RE = /["'`]([^"'`]+)["'`]/g;
// Supabase registers keyed definitions via injectableTool(...) in
// packages/mcp-server-supabase/src/tools/*; also accept common SDK call shapes.
const CALL_RE = /(?:injectableTool|\.tool|registerTool|server\.registerTool)\s*\(/g;

function walk(dir, out = []) {
  let entries;
  try { entries = readdirSync(dir); } catch { return out; }
  for (const e of entries) {
    if (e.startsWith('.') || ['node_modules', 'dist', 'build', 'fixtures'].includes(e)) continue;
    const p = join(dir, e);
    let st;
    try { st = statSync(p); } catch { continue; }
    if (st.isDirectory()) walk(p, out);
    else if (/\.(ts|tsx|mjs|js)$/.test(e) && !/\.(test|spec)\./.test(e)) out.push(p);
  }
  return out;
}

function registrations(file) {
  const src = readFileSync(file, 'utf8');
  const starts = [...src.matchAll(CALL_RE)].map((m) => m.index);
  const found = [];
  for (let i = 0; i < starts.length; i += 1) {
    const start = starts[i];
    // Never read past the next registration: a fixed-size window would pull
    // the following tool's description/annotation into this one's metadata.
    const limit = i + 1 < starts.length ? Math.min(starts[i + 1], start + 1400) : start + 1400;
    const window = src.slice(start, limit);
    const strings = [...window.matchAll(STR_RE)].map((x) => x[1]).filter(Boolean);
    // Take the candidate name first, then validate it. Filtering with NAME_RE
    // up front would silently drop invalid names instead of reporting them.
    const name = strings[0] ?? '';
    if (!name) continue;
    const desc = strings.find((s) => s !== name && s.length > 12) ?? '';
    found.push({
      name,
      description: desc,
      validName: NAME_RE.test(name),
      line: src.slice(0, start).split('\n').length,
      hasReadOnlyHint: /readOnlyHint\s*:/.test(window),
      file: relative(REPO, file),
    });
  }
  return found;
}

const tools = walk(ROOT).flatMap(registrations);
const errors = [];
const seen = new Map();
for (const t of tools) {
  const at = `${t.file}:${t.line} (${t.name})`;
  if (seen.has(t.name)) errors.push(`duplicate tool name "${t.name}" at ${at} and ${seen.get(t.name)}`);
  seen.set(t.name, at);
  if (!t.validName) errors.push(`invalid tool name "${t.name}" at ${at}`);
  if (!t.description) errors.push(`missing description at ${at}`);
  else if (PLACEHOLDER.test(t.description)) errors.push(`placeholder description at ${at}`);
  if (!t.hasReadOnlyHint) errors.push(`missing readOnlyHint annotation at ${at}`);
}

const report = { root: relative(REPO, ROOT), scanned: tools.length, unique: seen.size, errors };
if (AS_JSON) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`MCP tool manifest: ${tools.length} registrations, ${seen.size} unique names in ${report.root}`);
  if (errors.length) {
    for (const e of errors) console.error(`  - ${e}`);
    console.error(`\n${errors.length} problem(s). Tool descriptions are model input; fix before release.`);
  } else {
    console.log('OK: names unique, descriptions present, readOnlyHint annotated.');
  }
}
process.exitCode = errors.length ? 1 : tools.length === 0 ? 2 : 0;
