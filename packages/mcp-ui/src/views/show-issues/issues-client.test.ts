import { describe, expect, it, vi } from 'vitest';
import type { CallTool } from '../../shared/call-tool';
import { fetchIssue, fetchIssuesPage } from './issues-client';
import { OUT_OF_STEP_MESSAGE } from './issues-schema';

function fakeCallTool(result: unknown) {
  const callTool = vi.fn().mockResolvedValue(result);
  return { callTool: callTool as unknown as CallTool, mock: callTool };
}

const row = {
  id: 'rls_disabled_in_public',
  category: 'security',
  title: 'RLS disabled in public',
  severity: 'critical',
  affected_count: 3,
};

describe('fetchIssuesPage', () => {
  it('asks for the first page with only the type', async () => {
    const { callTool, mock } = fakeCallTool({ issues: [] });
    await fetchIssuesPage(callTool, { type: 'all', cursor: null });
    expect(mock).toHaveBeenCalledWith('app_paginate_issues', { type: 'all' });
  });

  it('asks for a first page without the counts', async () => {
    const { callTool, mock } = fakeCallTool({ issues: [] });
    await fetchIssuesPage(callTool, {
      type: 'security',
      cursor: null,
      counts: false,
    });
    expect(mock).toHaveBeenCalledWith('app_paginate_issues', {
      type: 'security',
      counts: false,
    });
  });

  it('passes the project and cursor when known', async () => {
    const { callTool, mock } = fakeCallTool({ issues: [] });
    await fetchIssuesPage(callTool, {
      type: 'security',
      cursor: 'next',
      projectId: 'abcdefghijklmnopqrst',
    });
    expect(mock).toHaveBeenCalledWith('app_paginate_issues', {
      project_id: 'abcdefghijklmnopqrst',
      type: 'security',
      cursor: 'next',
    });
  });

  it('returns the parsed page and its dropped rows', async () => {
    const { callTool } = fakeCallTool({
      issues: [row, { id: 'bad' }],
      next_cursor: 'next',
    });
    await expect(
      fetchIssuesPage(callTool, { type: 'all', cursor: null })
    ).resolves.toEqual({
      page: { issues: [row], checks: [], next_cursor: 'next' },
      dropped: 1,
    });
  });

  it('throws when the result is not a page', async () => {
    const { callTool } = fakeCallTool({ rows: [] });
    await expect(
      fetchIssuesPage(callTool, { type: 'all', cursor: null })
    ).rejects.toThrow(OUT_OF_STEP_MESSAGE);
  });

  it('passes on tool errors', async () => {
    const callTool = vi
      .fn()
      .mockRejectedValue(new Error('Project not found')) as unknown as CallTool;
    await expect(
      fetchIssuesPage(callTool, { type: 'all', cursor: null })
    ).rejects.toThrow('Project not found');
  });
});

describe('fetchIssue', () => {
  const summary = { id: row.id, category: 'security' } as const;
  const object = (n: number) => ({
    id: `object_${n}`,
    resource: { type: 'table', name: `table_${n}`, schema: 'public' },
    detail: `Detail ${n}`,
    severity: 'warning',
  });
  const full = {
    ...row,
    description: 'Description',
    source: 'lint',
    docs_url: 'https://supabase.com/docs/lint',
    affected: [object(1), { id: 'bad' }, object(2)],
  };

  it("asks for the row's issue by id and category, and the project when known", async () => {
    const { callTool, mock } = fakeCallTool(full);
    await fetchIssue(callTool, { issue: summary });
    expect(mock).toHaveBeenLastCalledWith('app_get_issue', {
      id: 'rls_disabled_in_public',
      category: 'security',
    });

    await fetchIssue(callTool, {
      issue: summary,
      projectId: 'abcdefghijklmnopqrst',
    });
    expect(mock).toHaveBeenLastCalledWith('app_get_issue', {
      id: 'rls_disabled_in_public',
      project_id: 'abcdefghijklmnopqrst',
      category: 'security',
    });
  });

  it('returns the parsed issue, leaving out objects it cannot read', async () => {
    const { callTool } = fakeCallTool(full);
    await expect(fetchIssue(callTool, { issue: summary })).resolves.toEqual({
      id: 'rls_disabled_in_public',
      category: 'security',
      description: 'Description',
      docs_url: 'https://supabase.com/docs/lint',
      affected_count: 3,
      affected: [object(1), object(2)],
    });
  });

  it('throws when the result is not an issue', async () => {
    const { callTool } = fakeCallTool({ issues: [] });
    await expect(fetchIssue(callTool, { issue: summary })).rejects.toThrow(
      OUT_OF_STEP_MESSAGE
    );
  });
});
