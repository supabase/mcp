import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import { viewsChannelName } from '../../shared/use-supersession';
import { CANNOT_RELOAD_MESSAGE } from './refresh-tool';
import { RETIRED_NOTICE } from './ShowIssues';
import { FakeBroadcastChannel } from '../../../test/fake-broadcast-channel';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callTool,
  callViewTool,
  cleanupView,
  click,
  inView,
  issues,
  manyIssues,
  page,
  PROJECT,
  refreshTool,
  renderView,
  resetHost,
  settle,
  updateModelContext,
  deferred,
} from './test-harness';
import { host } from './test-host';

vi.mock('../../shared/use-mcp-view', async () =>
  (await import('./test-host')).mockUseMcpView()
);

beforeEach(resetHost);
afterEach(cleanupView);

describe('ShowIssues', () => {
  describe('retiring', () => {
    /** Another issues view of the project, opened at `at`, announces itself. */
    async function newerViewOpens(at = 2, project = PROJECT, scope?: string) {
      // The view joins the channel once it has hashed its key.
      await waitFor(() =>
        expect(
          [...FakeBroadcastChannel.open].some((open) => open.posted.length)
        ).toBe(true)
      );
      const name = await viewsChannelName({
        view: 'show-issues',
        project,
        scope,
      });
      if (!name) throw new Error('No channel name');
      const channel = new FakeBroadcastChannel(name);
      channel.postMessage({ at, id: 'newer' });
      return settle();
    }

    it('retires when a newer view of the project opens', async () => {
      manyIssues();
      const view = renderView();
      fireEvent.click(view.checkbox('Issue 1'));
      expect(updateModelContext).toHaveBeenCalledTimes(1);

      await newerViewOpens();

      expect(
        inView().getByText(
          'A newer issues view is open elsewhere in this chat.'
        )
      ).not.toBeNull();
      // The heading and the notice stay; the rows and every control go.
      expect(inView().getByRole('heading', { name: 'Issues' })).not.toBeNull();
      expect(view.titles()).toEqual([]);
      expect(inView().queryAllByRole('checkbox')).toEqual([]);
      expect(inView().queryAllByRole('button')).toEqual([]);
      expect(screen.queryByRole('button', { name: 'Refresh' })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
      // It takes back what it shared, once.
      expect(updateModelContext).toHaveBeenCalledTimes(2);
      expect(updateModelContext).toHaveBeenLastCalledWith({ content: [] });

      await newerViewOpens(3);
      expect(updateModelContext).toHaveBeenCalledTimes(2);
    });

    it('disables its view tool, so only the active view has it', async () => {
      manyIssues();
      renderView();
      expect(host.disabled).toEqual([]);

      await newerViewOpens();

      expect(host.disabled).toEqual(['refresh_issues_view']);
      await expect(callViewTool()).resolves.toEqual({
        content: [{ type: 'text', text: CANNOT_RELOAD_MESSAGE }],
        isError: true,
      });
      expect(callTool).not.toHaveBeenCalled();
    });

    it('retires only for a newer view in the conversation the server named', async () => {
      host.toolCall = {
        status: 'ready',
        data: {
          page: page({ rows: issues(1, 2), total: 2 }),
          paging: { type: 'all', project_id: PROJECT },
          opened: { at: 1, project: PROJECT },
          conversation_scope: 'conv-1',
        },
      };
      renderView();

      await newerViewOpens(2, PROJECT, 'conv-2');
      await newerViewOpens(3);
      expect(inView().queryByText(RETIRED_NOTICE)).toBeNull();

      await newerViewOpens(4, PROJECT, 'conv-1');
      expect(inView().getByText(RETIRED_NOTICE)).not.toBeNull();
    });

    it('stays active for an older view or another project', async () => {
      host.toolCall = {
        status: 'ready',
        data: {
          page: page({ rows: issues(1, 2), total: 2 }),
          paging: { type: 'all', project_id: PROJECT },
          opened: { at: 5, project: PROJECT },
        },
      };
      renderView();

      await newerViewOpens(1);
      await newerViewOpens(9, 'zyxwvutsrqponmlkjihg');

      expect(inView().queryByText(RETIRED_NOTICE)).toBeNull();
      expect(screen.getByRole('button', { name: 'Refresh' })).not.toBeNull();
      expect(updateModelContext).not.toHaveBeenCalled();
    });

    it('fails a refresh_issues_view call in flight instead of reporting counts', async () => {
      manyIssues();
      const { promise, resolve: answer } = deferred();
      callTool.mockReturnValueOnce(promise);
      const view = renderView();
      const tool = refreshTool();
      if (!tool) throw new Error('No refresh_issues_view');

      let pending: Promise<unknown> = Promise.resolve();
      act(() => {
        pending = tool.handler().then(
          (text) => ({ text }),
          (err: Error) => ({ error: err.message })
        );
      });
      await newerViewOpens();
      expect(inView().getByText(RETIRED_NOTICE)).not.toBeNull();

      answer(page({ rows: issues(1, 2), total: 2 }));
      await settle();
      await expect(pending).resolves.toEqual({ error: CANNOT_RELOAD_MESSAGE });
      expect(view.titles()).toEqual([]);
    });

    it('ignores a page that arrives after it retired', async () => {
      manyIssues();
      const { promise, resolve: answer } = deferred();
      callTool.mockReturnValueOnce(promise);
      const view = renderView();

      click('Refresh');
      await newerViewOpens();
      expect(inView().getByText(RETIRED_NOTICE)).not.toBeNull();

      answer(page({ rows: issues(30, 31), total: 2 }));
      await settle();
      expect(inView().getByText(RETIRED_NOTICE)).not.toBeNull();
      expect(view.titles()).toEqual([]);
      expect(callTool).toHaveBeenCalledTimes(1);
      expect(updateModelContext).toHaveBeenCalledTimes(1);
      expect(updateModelContext).toHaveBeenLastCalledWith({ content: [] });
    });
  });
});
