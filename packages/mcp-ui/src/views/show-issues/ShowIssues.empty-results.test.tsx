import { screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OUT_OF_STEP_MESSAGE } from './issues-schema';
import {
  callTool,
  callViewTool,
  cleanupView,
  delivered,
  FILL,
  FIT,
  inView,
  issue,
  manyIssues,
  page,
  renderView,
  resetHost,
  settle,
} from './test-harness';
import { host } from './test-host';

vi.mock('../../shared/use-mcp-view', async () =>
  (await import('./test-host')).mockUseMcpView()
);

beforeEach(resetHost);
afterEach(cleanupView);

describe('ShowIssues empty and unreadable results', () => {
  const newer = { ...issue(1), category: 'capacity' };

  it.each([FIT, FILL])(
    'never reports an all-dropped list as empty in $displayMode',
    async (context) => {
      host.hostContext = context;
      delivered(page({ rows: [newer], total: 1 }));
      renderView();

      expect(inView().getByText('1 issue could not be shown.')).not.toBeNull();
      expect(inView().queryByText('No issues found')).toBeNull();
      expect(inView().getByText(OUT_OF_STEP_MESSAGE)).not.toBeNull();
      await waitFor(() =>
        expect(screen.getByRole('alert').textContent).toBe(OUT_OF_STEP_MESSAGE)
      );
      expect(screen.getByRole('status').textContent).toBe('');
    }
  );

  it.each([FIT, FILL])(
    'reports zero for a valid empty reload in $displayMode',
    async (context) => {
      host.hostContext = context;
      manyIssues();
      callTool.mockResolvedValueOnce(page({ rows: [] }));
      renderView();

      await expect(callViewTool()).resolves.toEqual({
        content: [{ type: 'text', text: 'Issues reloaded: 0 issues, was 23.' }],
      });
      expect(inView().getByText('No issues found')).not.toBeNull();
      expect(host.tracked).toMatchObject([
        {
          event: 'mcp_app_view_refresh_completed',
          properties: { trigger: 'agent', outcome: 'success' },
        },
      ]);
    }
  );

  it.each([null, ''])(
    'reports an unreadable reload as an error with next_cursor %j',
    async (next_cursor) => {
      manyIssues();
      callTool.mockResolvedValueOnce(page({ rows: [newer], next_cursor }));
      renderView();

      await expect(callViewTool()).resolves.toEqual({
        isError: true,
        content: [{ type: 'text', text: OUT_OF_STEP_MESSAGE }],
      });
      expect(inView().getByText(OUT_OF_STEP_MESSAGE)).not.toBeNull();
      expect(inView().getByText('1 issue could not be shown.')).not.toBeNull();
      expect(host.tracked).toMatchObject([
        {
          event: 'mcp_app_view_refresh_completed',
          properties: { trigger: 'agent', outcome: 'error' },
        },
      ]);
    }
  );

  it.each([FIT, FILL])(
    'keeps warnings and the server total after an unreadable reload in $displayMode',
    async (context) => {
      host.hostContext = context;
      manyIssues();
      callTool.mockResolvedValueOnce(
        page({
          rows: [newer],
          total: 1,
          checks: [
            { type: 'security', status: 'complete' },
            { type: 'health', status: 'unavailable', reason: 'Bad Gateway' },
          ],
        })
      );
      renderView();

      await expect(callViewTool()).resolves.toEqual({
        isError: true,
        content: [{ type: 'text', text: OUT_OF_STEP_MESSAGE }],
      });
      expect(inView().getByText('1 issue could not be shown.')).not.toBeNull();
      expect(
        inView().getByText('Health checks could not be read: Bad Gateway')
      ).not.toBeNull();
      expect(inView().queryByText(/^No issues found/)).toBeNull();

      callTool.mockResolvedValueOnce(page({ rows: [], next_cursor: '' }));
      await expect(callViewTool()).resolves.toEqual({
        content: [{ type: 'text', text: 'Issues reloaded: 0 issues, was 1.' }],
      });
    }
  );

  it('keeps paging and does not infer totals from the readable rows alone', async () => {
    manyIssues();
    callTool
      .mockResolvedValueOnce(page({ rows: [newer], next_cursor: 'c1' }))
      .mockResolvedValueOnce(page({ rows: [issue(2)], next_cursor: 'c2' }))
      .mockResolvedValueOnce(
        page({ rows: [{ ...issue(5), severity: 'notice' }] })
      );
    const view = renderView();
    await expect(callViewTool()).resolves.toEqual({
      content: [
        {
          type: 'text',
          text: 'Issues reloaded. There were 23 issues before.',
        },
      ],
    });
    await settle();
    expect(view.titles()).toEqual(['Issue 2']);
    expect(inView().queryByText(OUT_OF_STEP_MESSAGE)).toBeNull();

    callTool.mockResolvedValueOnce(page({ rows: [newer, issue(3), issue(4)] }));
    await expect(callViewTool()).resolves.toEqual({
      content: [{ type: 'text', text: 'Issues reloaded.' }],
    });
    expect(view.titles()).toEqual(['Issue 3', 'Issue 4']);
  });
});
