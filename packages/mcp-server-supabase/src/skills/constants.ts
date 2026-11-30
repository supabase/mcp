/**
 * Discovery index from the latest `supabase/agent-skills` GitHub release.
 * Each entry names a `.tar.gz` archive and its tarball-level sha256 digest.
 */
export const AGENT_SKILLS_INDEX_URL =
  'https://github.com/supabase/agent-skills/releases/latest/download/index.json';

/**
 * Default freshness window for a fetched skills manifest before the next
 * call re-fetches it. Chosen to keep a hosted server's `skills/list` /
 * `skills/get` reasonably current without re-downloading and re-unpacking
 * every skill archive on every request.
 */
export const DEFAULT_SKILLS_TTL_MS = 5 * 60 * 1000;

/** Default per-request timeout for fetching the skills index and archives. */
export const DEFAULT_SKILLS_FETCH_TIMEOUT_MS = 10_000;

/**
 * Scheme of the skill resource URIs this server mints
 * (`skill://<name>/<path>`), as SEP-2640 recommends. SDK 2.4.0 no longer
 * exports it.
 */
export const SKILL_URI_SCHEME = 'skill:';

/** The file every skill archive must contain at its root (SEP-2640). */
export const SKILL_MANIFEST_FILENAME = 'SKILL.md';
