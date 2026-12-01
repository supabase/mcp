import { createMcpHandler } from '@modelcontextprotocol/server';
import packageJson from '../../package.json' with { type: 'json' };
import {
  createSupabaseMcpServer,
  type SupabaseMcpServerOptions,
} from '../server.js';
import { createSkillsProvider } from '../skills/index.js';

const { version } = packageJson;

// Modern protocol only: created with `legacy: 'reject'`, so a client that
// speaks just the 2025-era protocol gets an HTTP 400 instead of being served.
export function createSupabaseMcpHandler(options: SupabaseMcpServerOptions) {
  const skills =
    options.skills &&
    !('getManifest' in options.skills) &&
    !options.skills.provider &&
    (options.skills.fetchImpl !== undefined || options.skills.now !== undefined)
      ? {
          ...options.skills,
          provider: createSkillsProvider({
            userAgent: `supabase-mcp/${version}`,
            ...options.skills,
          }),
        }
      : options.skills;
  const serverOptions =
    skills === options.skills ? options : { ...options, skills };

  return createMcpHandler(() => createSupabaseMcpServer(serverOptions), {
    legacy: 'reject',
  });
}
