import { act, fireEvent, screen, within } from '@testing-library/react';
import { ToolCallError } from '../../shared/call-tool';
import { INVALID_CURSOR_CODE, LIST_CHANGED_MESSAGE } from './issues-list';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callTool,
  cleanupView,
  click,
  delivered,
  FILL_NARROW,
  FIT,
  inView,
  issue,
  issues,
  loadMore,
  manyIssues,
  page,
  PROJECT,
  renderView,
  resetHost,
  retry,
  settle,
  deferred,
} from './test-harness';
import { host } from './test-host';

vi.mock('../../shared/use-mcp-view', async () =>
  (await import('./test-host')).mockUseMcpView()
);

beforeEach(resetHost);
afterEach(cleanupView);

describe('ShowIssues', () => {
  describe('fill layout', () => {
    beforeEach(() => {
      host.displayModes = ['fullscreen', 'inline'];
      host.hostContext = FILL_NARROW;
    });

    it('lists the rows in one scrolling pane, with the selection pinned under it and no pager', () => {
      manyIssues();
      const view = renderView();

      const section = view.section();
      expect(section.getAttribute('data-layout')).toBe('fill');
      expect(section.getAttribute('data-capped')).toBe('false');
      const pane = section.querySelector(
        '[data-slot="main"] > [data-slot="list-pane"]'
      )!;
      expect(pane.querySelector('.issues-list')).not.toBeNull();
      expect(pane.contains(loadMore())).toBe(true);
      // Every loaded row, not a page of them, and nothing kept in reserve.
      expect(view.titles()).toHaveLength(20);
      expect(section.querySelector('.pager')).toBeNull();
      const footer = section.querySelector('footer')!;
      expect(
        within(footer).getByRole('button', { name: 'Review selected' })
      ).not.toBeNull();
      expect(callTool).not.toHaveBeenCalled();
    });

    it("fills a fullscreen cap, as ChatGPT sends it, at the cap's height", () => {
      host.hostContext = {
        ...FILL_NARROW,
        containerDimensions: { maxWidth: 588, maxHeight: 797 },
      };
      manyIssues();
      const view = renderView();

      const section = view.section();
      expect(section.getAttribute('data-layout')).toBe('fill');
      expect(section.getAttribute('data-capped')).toBe('true');
      expect(
        section.style.getPropertyValue('--sb-view-show-issues-capped-height')
      ).toBe('797px');
      expect(view.titles()).toHaveLength(20);
      expect(loadMore()).not.toBeNull();
    });

    it('appends the next page with its cursor, then has no Load more at the end', async () => {
      manyIssues();
      const { promise, resolve: answer } = deferred();
      callTool.mockReturnValueOnce(promise);
      const view = renderView();

      click('Load more');
      expect(callTool).toHaveBeenCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'all',
        cursor: 'c1',
      });
      // Loading: the rows stay, and the button stays, busy, where focus is.
      expect(view.titles()).toHaveLength(20);
      expect(loadMore()!.getAttribute('aria-disabled')).toBe('true');
      click('Load more');
      expect(callTool).toHaveBeenCalledTimes(1);

      await act(async () => answer(page({ rows: issues(21, 23), total: 23 })));
      expect(view.titles()).toEqual(issues(1, 23).map((issue) => issue.title));
      expect(loadMore()).toBeNull();
    });

    it('keeps Load more while the server has more, and uses each next cursor', async () => {
      delivered(page({ rows: issues(1, 20), total: 45, next_cursor: 'c1' }));
      callTool
        .mockResolvedValueOnce(
          page({ rows: issues(21, 40), total: 45, next_cursor: 'c2' })
        )
        .mockResolvedValueOnce(page({ rows: issues(41, 45), total: 45 }));
      const view = renderView();

      click('Load more');
      await settle();
      expect(view.titles()).toHaveLength(40);
      expect(loadMore()!.hasAttribute('aria-disabled')).toBe(false);

      click('Load more');
      expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'all',
        cursor: 'c2',
      });
      await settle();
      expect(view.titles()).toHaveLength(45);
      expect(loadMore()).toBeNull();
    });

    it('shows a failed load in place of Load more, keeps the rows, and retries', async () => {
      manyIssues();
      callTool.mockRejectedValueOnce(new Error('Forbidden'));
      const view = renderView();

      click('Load more');
      await settle();
      const end = view.section().querySelector<HTMLElement>('.load-more')!;
      expect(within(end).getByText('Forbidden')).not.toBeNull();
      expect(view.titles()).toHaveLength(20);
      expect(loadMore()).toBeNull();

      callTool.mockResolvedValueOnce(page({ rows: issues(21, 23), total: 23 }));
      click('Retry');
      expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'all',
        cursor: 'c1',
      });
      await settle();
      expect(view.titles()).toHaveLength(23);
      expect(inView().queryByText('Forbidden')).toBeNull();
      expect(retry()).toBeNull();
    });

    it('offers no retry when the server rejects the cursor, and Refresh starts over', async () => {
      manyIssues();
      callTool.mockRejectedValueOnce(
        new ToolCallError('The cursor is invalid.', INVALID_CURSOR_CODE)
      );
      const view = renderView();

      click('Load more');
      await settle();
      expect(inView().getByText(LIST_CHANGED_MESSAGE)).not.toBeNull();
      expect(retry()).toBeNull();
      expect(view.titles()).toHaveLength(20);

      callTool.mockResolvedValueOnce(
        page({ rows: issues(1, 20), total: 21, next_cursor: 'c2' })
      );
      click('Refresh');
      await settle();
      expect(inView().queryByText(LIST_CHANGED_MESSAGE)).toBeNull();
      expect(loadMore()).not.toBeNull();
    });

    it('keeps the selection across appends', async () => {
      manyIssues();
      callTool.mockResolvedValueOnce(page({ rows: issues(21, 23), total: 23 }));
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      click('Load more');
      await settle();
      fireEvent.click(view.checkbox('Issue 22'));
      expect(view.checkbox('Issue 1').checked).toBe(true);
      expect(
        screen.getByRole('button', { name: 'Review selected (2)' })
      ).not.toBeNull();
    });

    it('starts over from the first page on Refresh', async () => {
      manyIssues();
      callTool.mockResolvedValueOnce(page({ rows: issues(21, 23), total: 23 }));
      const view = renderView();
      click('Load more');
      await settle();
      expect(view.titles()).toHaveLength(23);

      callTool.mockResolvedValueOnce(
        page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
      );
      click('Refresh');
      expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'all',
      });
      await settle();
      expect(view.titles()).toHaveLength(20);
      expect(loadMore()).not.toBeNull();
    });

    it('keeps the loaded rows and the selection from fill to fit and back', async () => {
      manyIssues();
      callTool.mockResolvedValueOnce(page({ rows: issues(21, 23), total: 23 }));
      const view = renderView();
      click('Load more');
      await settle();
      fireEvent.click(view.checkbox('Issue 22'));

      view.hostContextChanged(FIT);
      expect(view.section().hasAttribute('data-layout')).toBe(false);
      expect(view.range()).toBe('1–5 of 23');
      for (let i = 0; i < 4; i++) click('Next page');
      // Rows loaded in fill page without asking the server again.
      expect(view.range()).toBe('21–23 of 23');
      expect(view.checkbox('Issue 22').checked).toBe(true);
      expect(callTool).toHaveBeenCalledTimes(1);

      view.hostContextChanged(FILL_NARROW);
      expect(view.titles()).toHaveLength(23);
      expect(view.checkbox('Issue 22').checked).toBe(true);
      expect(
        screen.getByRole('button', { name: 'Review selected (1)' })
      ).not.toBeNull();
      expect(callTool).toHaveBeenCalledTimes(1);
    });

    it('shows every loaded row from fit, without fetching, and fit returns to its page', () => {
      host.hostContext = FIT;
      manyIssues();
      const view = renderView();
      click('Next page');
      expect(view.range()).toBe('6–10 of 23');

      view.hostContextChanged(FILL_NARROW);
      expect(view.titles()).toHaveLength(20);
      expect(loadMore()).not.toBeNull();

      view.hostContextChanged(FIT);
      expect(view.range()).toBe('6–10 of 23');
      expect(callTool).not.toHaveBeenCalled();
    });

    describe('focus when Load more goes', () => {
      it('moves to the first appended row at the end of the list', async () => {
        manyIssues();
        callTool.mockResolvedValueOnce(
          page({ rows: issues(21, 23), total: 23 })
        );
        const view = renderView();

        loadMore()!.focus();
        click('Load more');
        await settle();
        expect(loadMore()).toBeNull();
        expect(document.activeElement).toBe(view.checkbox('Issue 21'));
      });

      it('moves to Refresh when the server rejects the cursor', async () => {
        manyIssues();
        callTool.mockRejectedValueOnce(
          new ToolCallError('The cursor is invalid.', INVALID_CURSOR_CODE)
        );
        renderView();

        loadMore()!.focus();
        click('Load more');
        await settle();
        expect(document.activeElement).toBe(
          screen.getByRole('button', { name: 'Refresh' })
        );
      });

      it('stays where the user put it', async () => {
        manyIssues();
        callTool.mockResolvedValueOnce(
          page({ rows: issues(21, 23), total: 23 })
        );
        const view = renderView();

        loadMore()!.focus();
        click('Load more');
        view.checkbox('Issue 3').focus();
        await settle();
        expect(document.activeElement).toBe(view.checkbox('Issue 3'));
      });
    });
  });
});
