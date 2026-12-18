import { fireEvent, screen, waitFor } from '@testing-library/react';
import { ToolCallError } from '../../shared/call-tool';
import { readViewData } from '../../shared/tool-result';
import { INVALID_CURSOR_CODE, LIST_CHANGED_MESSAGE } from './issues-list';
import { OUT_OF_STEP_MESSAGE } from './issues-schema';
import {
  CANNOT_RELOAD_MESSAGE,
  REFRESH_TOOL_DESCRIPTION,
} from './refresh-tool';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callTool,
  callViewTool,
  cleanupView,
  click,
  delivered,
  inView,
  issue,
  issues,
  manyIssues,
  page,
  PROJECT,
  refreshTool,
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

describe('ShowIssues', () => {
  describe('errors', () => {
    it('shows why show_issues gave no list, and refreshes', async () => {
      host.toolCall = { status: 'error', message: 'Project not found' };
      callTool.mockResolvedValue(page({ rows: issues(1, 2), total: 2 }));
      const view = renderView();

      expect(
        inView().getByText(/^Issues are unavailable\. Project not found$/)
      ).not.toBeNull();
      click('Refresh');
      await settle();
      expect(view.titles()).toEqual(['Issue 1', 'Issue 2']);
    });

    it('offers no Refresh after a failed call whose arguments the host never sent', () => {
      host.input = undefined;
      host.toolCall = { status: 'error', message: 'Project not found' };
      renderView();

      expect(
        inView().getByText(/^Issues are unavailable\. Project not found$/)
      ).not.toBeNull();
      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
    });

    it('shows a cancelled call as unavailable', () => {
      host.toolCall = { status: 'cancelled', reason: 'Stopped by the user' };
      renderView();

      expect(
        inView().getByText(/^Issues are unavailable\. Stopped by the user$/)
      ).not.toBeNull();
    });

    it("says the view and server are out of step when the result can't be read", () => {
      host.toolCall = { status: 'ready', data: { page: { rows: [] } } };
      renderView();

      expect(
        inView().getByText(`Issues are unavailable. ${OUT_OF_STEP_MESSAGE}`)
      ).not.toBeNull();
    });

    it('says they are out of step when the result carries no view data', () => {
      // `readViewData` gives `undefined` for a result without `_meta`.
      host.toolCall = { status: 'ready', data: undefined };
      renderView();

      expect(
        inView().getByText(`Issues are unavailable. ${OUT_OF_STEP_MESSAGE}`)
      ).not.toBeNull();
    });

    it('reads the view data from _meta, never the prose text', () => {
      renderView();

      expect(host.read).toBe(readViewData);
    });

    it("warns about a category that couldn't be read, never as no issues", () => {
      delivered(
        page({
          rows: [],
          total: 0,
          checks: [
            { type: 'security', status: 'complete' },
            {
              type: 'health',
              status: 'unavailable',
              reason: 'Service Unavailable',
            },
          ],
        })
      );
      renderView();

      expect(
        inView().getByText(
          'Health checks could not be read: Service Unavailable'
        )
      ).not.toBeNull();
      expect(inView().queryByText('No issues found')).toBeNull();
      expect(
        inView().getByText('No issues found in the checks that could be read.')
      ).not.toBeNull();
    });

    it('shows no warning for a category the platform does not offer', () => {
      delivered(
        page({
          rows: [],
          total: 0,
          checks: [
            { type: 'security', status: 'complete' },
            {
              type: 'health',
              status: 'unsupported',
              reason: 'Health issues are not supported by this platform',
            },
          ],
        })
      );
      renderView();

      expect(inView().getByText('No issues found')).not.toBeNull();
      expect(inView().queryByText(/could not be read/)).toBeNull();
    });

    it('shows no issues from an empty, complete list', () => {
      // No `total`: the empty state doesn't rely on it.
      delivered(page({ rows: [] }));
      renderView();

      expect(inView().getByText('No issues found')).not.toBeNull();
    });

    it('keeps the selection when a refresh fails, and refreshes again', async () => {
      manyIssues();
      callTool.mockRejectedValueOnce(new Error('Forbidden'));
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      click('Refresh');
      await settle();
      expect(inView().getByText('Forbidden')).not.toBeNull();
      expect(view.titles()).toEqual([]);
      expect(
        screen.getByRole('button', { name: 'Review selected (1)' })
      ).not.toBeNull();
      await waitFor(() =>
        expect(screen.getByRole('alert').textContent).toBe('Forbidden')
      );

      callTool.mockResolvedValueOnce(
        page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
      );
      click('Refresh');
      await settle();
      expect(view.checkbox('Issue 1').checked).toBe(true);
      // The failure no longer holds, so its alert goes.
      expect(screen.getByRole('alert').textContent).toBe('');
    });

    it('shows a failed next page on that page, with Previous still working, and Refresh starts over', async () => {
      manyIssues();
      callTool.mockRejectedValueOnce(new Error('Forbidden'));
      const view = renderView();

      for (let i = 0; i < 4; i++) click('Next page');
      await settle();
      expect(inView().getByText('Forbidden')).not.toBeNull();

      click('Previous page');
      expect(view.range()).toBe('16–20 of 23');
      click('Next page');
      expect(inView().getByText('Forbidden')).not.toBeNull();
      expect(callTool).toHaveBeenCalledTimes(1);

      callTool.mockResolvedValueOnce(
        page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
      );
      click('Refresh');
      expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'all',
      });
      await settle();
      expect(view.range()).toBe('1–5 of 23');
      expect(view.titles()).toEqual([
        'Issue 1',
        'Issue 2',
        'Issue 3',
        'Issue 4',
        'Issue 5',
      ]);
    });

    it('starts over from the first page when the cursor is rejected', async () => {
      manyIssues();
      callTool.mockRejectedValueOnce(
        new ToolCallError('The cursor is invalid.', INVALID_CURSOR_CODE)
      );
      const view = renderView();

      for (let i = 0; i < 4; i++) click('Next page');
      await settle();
      expect(inView().getByText(LIST_CHANGED_MESSAGE)).not.toBeNull();

      callTool.mockResolvedValueOnce(
        page({ rows: issues(1, 20), total: 21, next_cursor: 'c2' })
      );
      click('Refresh');
      expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'all',
      });
      await settle();
      expect(view.range()).toBe('1–5 of 21');
    });

    it("reports rows it couldn't read", () => {
      delivered(
        page({
          rows: [issue(1), { id: 'x', category: 'billing' }, { nope: true }],
          total: 3,
        })
      );
      const view = renderView();

      expect(inView().getByText('2 issues could not be shown.')).not.toBeNull();
      expect(view.titles()).toEqual(['Issue 1']);
    });
  });

  describe('host without tool calls', () => {
    it('pages the delivered issues and says more exist', () => {
      host.callTool = undefined;
      manyIssues();
      const view = renderView();

      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
      expect(
        inView().getByText('Showing 20 of 23. Ask the assistant for the rest.')
      ).not.toBeNull();
      for (let i = 0; i < 3; i++) click('Next page');
      expect(view.range()).toBe('16–20 of 23');
      expect(
        screen.getByRole<HTMLButtonElement>('button', { name: 'Next page' })
          .disabled
      ).toBe(true);
    });
  });

  describe('refresh_issues_view', () => {
    it('is registered before the view connects', () => {
      renderView();

      expect(host.log).toEqual(['registered refresh_issues_view', 'connected']);
      expect(refreshTool()).toMatchObject({
        description: REFRESH_TOOL_DESCRIPTION,
        disabled: false,
      });
    });

    it('reloads the list from the first page and returns the counts', async () => {
      manyIssues();
      callTool.mockResolvedValue(
        page({ rows: issues(1, 20), total: 21, next_cursor: 'c2' })
      );
      const view = renderView();
      click('Next page');

      await expect(callViewTool()).resolves.toEqual({
        content: [
          { type: 'text', text: 'Issues reloaded: 21 issues, was 23.' },
        ],
      });
      expect(callTool).toHaveBeenCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'all',
      });
      expect(view.range()).toBe('1–5 of 21');
    });

    it('returns an error, not 0 issues, when no check could be read after a populated load', async () => {
      manyIssues();
      callTool.mockResolvedValue(
        page({
          rows: [],
          total: 0,
          checks: [
            { type: 'security', status: 'unavailable', reason: 'Bad Gateway' },
            {
              type: 'performance',
              status: 'unavailable',
              reason: 'Bad Gateway',
            },
            { type: 'health', status: 'unavailable', reason: 'Bad Gateway' },
          ],
        })
      );
      renderView();
      expect(inView().getAllByRole('checkbox')).toHaveLength(5);

      await expect(callViewTool()).resolves.toEqual({
        content: [
          {
            type: 'text',
            text: 'Issues could not be reloaded: the security, performance and health checks are unavailable. This does not mean the project has no issues.',
          },
        ],
        isError: true,
      });
      expect(
        inView().getByText('Health checks could not be read: Bad Gateway')
      ).not.toBeNull();
    });

    it('labels the counts partial when some checks could not be read', async () => {
      manyIssues();
      callTool.mockResolvedValue(
        page({
          rows: issues(1, 2),
          total: 2,
          checks: [
            { type: 'security', status: 'complete' },
            { type: 'performance', status: 'complete' },
            { type: 'health', status: 'unavailable', reason: 'Bad Gateway' },
          ],
        })
      );
      renderView();

      await expect(callViewTool()).resolves.toEqual({
        content: [
          {
            type: 'text',
            text: 'Issues reloaded: 2 issues, was 23. Partial: the health check could not be read, so its issues are not counted.',
          },
        ],
      });
    });

    it('returns the failure, which the list shows too', async () => {
      manyIssues();
      callTool.mockRejectedValue(new Error('Forbidden'));
      renderView();

      await expect(callViewTool()).resolves.toEqual({
        content: [{ type: 'text', text: 'Forbidden' }],
        isError: true,
      });
      expect(inView().getByText('Forbidden')).not.toBeNull();
    });

    it("reloads the list of the opening data's type, registered once", async () => {
      host.input = undefined;
      const view = renderView();
      host.input = { project_id: PROJECT, type: 'security' };
      view.rerender();
      manyIssues({ type: 'security', project_id: PROJECT });
      view.rerender();
      callTool.mockResolvedValue(page({ rows: issues(1, 2), total: 2 }));

      await expect(callViewTool()).resolves.toEqual({
        content: [{ type: 'text', text: 'Issues reloaded: 2 issues, was 23.' }],
      });
      expect(callTool).toHaveBeenCalledTimes(1);
      expect(callTool).toHaveBeenCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'security',
      });
      expect(host.log).toEqual(['registered refresh_issues_view', 'connected']);
    });

    it('reloads nothing while the view opens, and the opening result still lands', async () => {
      const view = renderView();

      await expect(callViewTool()).resolves.toEqual({
        content: [{ type: 'text', text: 'The issues view did not reload.' }],
        isError: true,
      });
      expect(callTool).not.toHaveBeenCalled();

      manyIssues();
      view.rerender();
      expect(view.range()).toBe('1–5 of 23');
    });

    it("says it can't reload on a host without tool calls", async () => {
      host.callTool = undefined;
      manyIssues();
      renderView();

      await expect(callViewTool()).resolves.toEqual({
        content: [{ type: 'text', text: CANNOT_RELOAD_MESSAGE }],
        isError: true,
      });
    });
  });
});
