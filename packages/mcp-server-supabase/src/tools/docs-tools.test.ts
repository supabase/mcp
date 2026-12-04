import { describe, expect, it, vi } from 'vitest';
import type { ContentApiClient } from '../content-api/index.js';
import { getDocsTools } from './docs-tools.js';

describe('docs-tools', () => {
  it('falls back to a schema-less description when loadSchema fails', async () => {
    const contentApiClient: ContentApiClient = {
      loadSchema: vi
        .fn()
        .mockRejectedValue(
          new Error(
            'Failed to fetch Supabase Content API GraphQL schema: HTTP status 500'
          )
        ),
      query: vi.fn().mockResolvedValue({ ok: true }),
      setUserAgent: vi.fn(),
    };

    const { search_docs } = getDocsTools({ contentApiClient });
    const description =
      typeof search_docs.description === 'function'
        ? await search_docs.description()
        : search_docs.description;

    expect(description).toContain(
      'Search the Supabase documentation using GraphQL.'
    );
    expect(description).toContain('searchDocs(query:');
    expect(description).toContain('unavailable');
  });

  it('recovers when a later loadSchema call succeeds', async () => {
    const loadSchema = vi
      .fn()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValueOnce('type Query { ok: Boolean }');

    const contentApiClient: ContentApiClient = {
      loadSchema,
      query: vi.fn().mockResolvedValue({ ok: true }),
      setUserAgent: vi.fn(),
    };

    const { search_docs } = getDocsTools({ contentApiClient });
    const resolveDescription = async () =>
      typeof search_docs.description === 'function'
        ? await search_docs.description()
        : search_docs.description;

    const degraded = await resolveDescription();
    expect(degraded).toContain('unavailable');

    const recovered = await resolveDescription();
    expect(recovered).toContain('type Query { ok: Boolean }');
  });
});
