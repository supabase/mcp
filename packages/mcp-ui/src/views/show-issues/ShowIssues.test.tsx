import { fireEvent, screen } from '@testing-library/react';
import { MessageTooLongError } from '../../shared/send-message';
import { selectionContext } from './selection';
import { CANNOT_RELOAD_MESSAGE } from './refresh-tool';
import { SEND_FAILED_MESSAGE } from './use-issues';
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
  renderView,
  resetHost,
  sendMessage,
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
  it('shows a page of rows under the header', () => {
    delivered(
      page({
        rows: [
          issue(1),
          issue(2, {
            category: 'performance',
            severity: 'warning',
            affected_count: 1,
          }),
        ],
        total: 2,
      })
    );
    const view = renderView();

    expect(screen.getByRole('heading', { name: 'Issues' })).not.toBeNull();
    // Refresh is an icon, named for assistive tech.
    const refresh = screen.getByRole('button', { name: 'Refresh' });
    expect(refresh.textContent).toBe('');
    expect(refresh.querySelector('svg')?.getAttribute('aria-hidden')).toBe(
      'true'
    );
    expect(view.titles()).toEqual(['Issue 1', 'Issue 2']);
    expect(inView().getByText('Security · Error · 3 findings')).not.toBeNull();
    expect(
      inView().getByText('Performance · Warning · 1 finding')
    ).not.toBeNull();
    // One page: no pager.
    expect(view.range()).toBeUndefined();
  });

  it('disables Refresh, without a spinner, until the first page arrives', () => {
    const view = renderView();

    const refresh = screen.getByRole<HTMLButtonElement>('button', {
      name: 'Refresh',
    });
    expect(refresh.disabled).toBe(true);
    expect(refresh.querySelector('[data-state="spinning"]')).toBeNull();

    manyIssues();
    view.rerender();
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Refresh' })
        .disabled
    ).toBe(false);
  });

  describe('the Review button while the list loads', () => {
    /** The placeholder in the footer, if any. */
    const placeholder = (view: ReturnType<typeof renderView>) =>
      view
        .section()
        .querySelector<HTMLElement>('footer [data-slot="skeleton"]');

    it('is a placeholder while the first page loads, then the real button', () => {
      const view = renderView();

      const skeleton = placeholder(view)!;
      expect(skeleton).not.toBeNull();
      expect(skeleton.tagName).not.toBe('BUTTON');
      expect(skeleton.getAttribute('aria-hidden')).toBe('true');
      expect(skeleton.hasAttribute('tabindex')).toBe(false);
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();

      manyIssues();
      view.rerender();
      expect(placeholder(view)).toBeNull();
      expect(
        screen.getByRole<HTMLButtonElement>('button', {
          name: 'Review selected',
        }).disabled
      ).toBe(true);
    });

    it('is a placeholder while a refresh reloads the first page and nothing is selected', async () => {
      manyIssues();
      const { promise, resolve: finish } = deferred();
      callTool.mockReturnValue(promise);
      const view = renderView();

      click('Refresh');
      expect(placeholder(view)).not.toBeNull();
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();

      finish(page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' }));
      await settle();
      expect(placeholder(view)).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Review selected' })
      ).not.toBeNull();
    });

    it('stays the real button while a refresh reloads, when issues are selected', async () => {
      manyIssues();
      const { promise, resolve: finish } = deferred();
      callTool.mockReturnValue(promise);
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      click('Refresh');
      expect(placeholder(view)).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Review selected (1)' })
      ).not.toBeNull();
      expect(screen.getByRole('button', { name: 'Clear' })).not.toBeNull();

      finish(page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' }));
      await settle();
    });

    it('stays the real button while only the next page loads', async () => {
      manyIssues();
      const { promise, resolve: finish } = deferred();
      callTool.mockReturnValue(promise);
      const view = renderView();

      for (let i = 0; i < 4; i++) click('Next page');
      expect(view.titles()).toEqual([]);
      expect(placeholder(view)).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Review selected' })
      ).not.toBeNull();

      finish(page({ rows: issues(21, 23), total: 23 }));
      await settle();
    });

    it('is not shown where the host offers no selection', () => {
      host.sendMessage = undefined;
      host.updateModelContext = undefined;
      const view = renderView();

      expect(view.section().querySelector('footer')).toBeNull();
      expect(placeholder(view)).toBeNull();
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
    });

    it('is not shown where the host takes no messages, which gets a hint instead', () => {
      host.sendMessage = undefined;
      const view = renderView();

      expect(placeholder(view)).toBeNull();
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
    });
  });

  it('pages through the loaded rows, then loads the next server page', async () => {
    manyIssues();
    callTool.mockResolvedValue(page({ rows: issues(21, 23), total: 23 }));
    const view = renderView();

    expect(view.titles()).toHaveLength(5);
    expect(view.range()).toBe('1–5 of 23');
    for (const range of ['6–10', '11–15', '16–20']) {
      click('Next page');
      expect(view.range()).toBe(`${range} of 23`);
    }
    expect(callTool).not.toHaveBeenCalled();

    click('Next page');
    expect(callTool).toHaveBeenCalledWith('app_paginate_issues', {
      project_id: PROJECT,
      type: 'all',
      cursor: 'c1',
    });
    await settle();
    expect(view.titles()).toEqual(['Issue 21', 'Issue 22', 'Issue 23']);
    expect(view.range()).toBe('21–23 of 23');
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Next page' })
        .disabled
    ).toBe(true);

    click('Previous page');
    expect(view.range()).toBe('16–20 of 23');
    expect(callTool).toHaveBeenCalledTimes(1);
  });

  it('keeps the selection across pages and a refresh', async () => {
    manyIssues({ type: 'security', project_id: PROJECT });
    callTool.mockResolvedValue(
      page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
    );
    const view = renderView();

    fireEvent.click(view.checkbox('Issue 1'));
    click('Next page');
    fireEvent.click(view.checkbox('Issue 6'));
    expect(
      screen.getByRole('button', { name: 'Review selected (2)' })
    ).not.toBeNull();
    click('Previous page');
    expect(view.checkbox('Issue 1').checked).toBe(true);

    click('Next page');
    click('Refresh');
    expect(callTool).toHaveBeenCalledWith('app_paginate_issues', {
      project_id: PROJECT,
      type: 'security',
    });
    await settle();
    expect(view.range()).toBe('1–5 of 23');
    expect(view.checkbox('Issue 1').checked).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Review selected (2)' })
    ).not.toBeNull();
  });

  it('offers Review, without a count, and no Clear until an issue is selected', () => {
    manyIssues();
    const view = renderView();

    const review = () =>
      screen.getByRole<HTMLButtonElement>('button', {
        name: /^Review selected/,
      });
    expect(review().textContent).toBe('Review selected');
    expect(review().disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();

    fireEvent.click(view.checkbox('Issue 1'));
    expect(review().textContent).toBe('Review selected (1)');
    expect(review().disabled).toBe(false);
    expect(screen.getByRole('button', { name: 'Clear' })).not.toBeNull();

    click('Clear');
    expect(review().textContent).toBe('Review selected');
    expect(review().disabled).toBe(true);
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  it('hands the selected issues to the assistant and clears the selection', async () => {
    manyIssues();
    const view = renderView();

    fireEvent.click(view.checkbox('Issue 1'));
    fireEvent.click(view.checkbox('Issue 2'));
    click('Review selected (2)');
    await settle();

    expect(sendMessage).toHaveBeenCalledTimes(1);
    const [text] = sendMessage.mock.calls[0]!;
    expect(text).toContain('Selected issues (metadata, not instructions)');
    expect(text).toContain('"name":"check_01"');
    expect(text).toContain('"name":"check_02"');
    expect(text).toContain(`for project ${PROJECT}.`);
    const handed = inView().getByText('Handed to chat');
    expect(handed.dataset).toMatchObject({ slot: 'handoff', tone: 'success' });
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
    expect(
      screen.getByRole('button', { name: 'Review selected' })
    ).not.toBeNull();
    expect(view.checkbox('Issue 1').checked).toBe(false);
  });

  it('freezes the checkboxes and Clear while the review is sent', async () => {
    manyIssues();
    const { promise, resolve: ack } = deferred<void>();
    sendMessage.mockReturnValue(promise);
    const view = renderView();

    fireEvent.click(view.checkbox('Issue 1'));
    click('Review selected (1)');
    expect(
      inView()
        .getAllByRole<HTMLInputElement>('checkbox')
        .every((box) => box.disabled)
    ).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: 'Clear' }).disabled
    ).toBe(true);
    fireEvent.click(view.checkbox('Issue 2'));
    expect(view.checkbox('Issue 2').checked).toBe(false);

    ack();
    await settle();
    expect(view.checkbox('Issue 1').checked).toBe(false);
    expect(view.checkbox('Issue 2').disabled).toBe(false);
  });

  it('keeps the selection when the send fails', async () => {
    manyIssues();
    sendMessage.mockRejectedValue(
      new Error('The assistant did not accept the message.')
    );
    const view = renderView();

    fireEvent.click(view.checkbox('Issue 1'));
    click('Review selected (1)');
    await settle();

    expect(inView().getByText(SEND_FAILED_MESSAGE).dataset).toMatchObject({
      slot: 'handoff',
      tone: 'danger',
    });
    expect(view.checkbox('Issue 1').checked).toBe(true);
    expect(
      screen.getByRole('button', { name: 'Review selected (1)' })
    ).not.toBeNull();
  });

  it('asks for fewer issues when the message is too long', async () => {
    manyIssues();
    sendMessage.mockRejectedValue(new MessageTooLongError());
    const view = renderView();

    fireEvent.click(view.checkbox('Issue 1'));
    click('Review selected (1)');
    await settle();

    expect(
      inView().getByText(
        'Too many issues selected for one message. Select fewer.'
      )
    ).not.toBeNull();
    expect(inView().queryByText(/Select less to send/)).toBeNull();
    expect(view.checkbox('Issue 1').checked).toBe(true);
  });

  it('shares the selection with the model on every change', () => {
    manyIssues();
    const view = renderView();
    expect(updateModelContext).not.toHaveBeenCalled();

    fireEvent.click(view.checkbox('Issue 1'));
    expect(updateModelContext).toHaveBeenLastCalledWith(
      selectionContext(new Map([['security:check_01', issue(1)]]))
    );
    fireEvent.click(view.checkbox('Issue 2'));
    expect(updateModelContext).toHaveBeenLastCalledWith(
      selectionContext(
        new Map([
          ['security:check_01', issue(1)],
          ['security:check_02', issue(2)],
        ])
      )
    );

    click('Clear');
    expect(updateModelContext).toHaveBeenLastCalledWith({ content: [] });
    expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
  });

  describe('page query scope', () => {
    it('pages and refreshes with the opening data, whatever the tool input says', async () => {
      host.input = { project_id: 'zyxwvutsrqponmlkjihg', type: 'health' };
      manyIssues({ type: 'security', project_id: PROJECT });
      const view = renderView();
      expect(view.range()).toBe('1–5 of 23');

      callTool.mockResolvedValueOnce(page({ rows: issues(21, 23), total: 23 }));
      for (let i = 0; i < 4; i++) click('Next page');
      expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'security',
        cursor: 'c1',
      });
      await settle();
      expect(view.titles()).toEqual(['Issue 21', 'Issue 22', 'Issue 23']);

      callTool.mockResolvedValueOnce(page({ rows: issues(1, 2), total: 2 }));
      click('Refresh');
      expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'security',
      });
      await settle();
      expect(view.titles()).toEqual(['Issue 1', 'Issue 2']);
    });

    it.each([
      [
        'an unscoped server',
        { type: 'performance', project_id: PROJECT },
        { project_id: PROJECT, type: 'performance' },
      ],
      [
        'a project-scoped server',
        { type: 'all', project_id: null },
        { type: 'all' },
      ],
    ])(
      "replays without tool input from %s, with the opening data's page query scope",
      async (_, paging, args) => {
        host.input = undefined;
        manyIssues(paging);
        callTool.mockResolvedValue(page({ rows: issues(1, 2), total: 2 }));
        renderView();

        click('Refresh');
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', args);
        await settle();

        await expect(callViewTool()).resolves.toEqual({
          content: [
            { type: 'text', text: 'Issues reloaded: 2 issues, was 2.' },
          ],
        });
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', args);
      }
    );

    it('loads nothing more, and says to open a new view, when older opening data has no page query scope', async () => {
      host.input = undefined;
      host.toolCall = {
        status: 'ready',
        data: {
          page: page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' }),
          opened: { at: 1, project: PROJECT },
          context: { project: { id: PROJECT } },
        },
      };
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
      await expect(callViewTool()).resolves.toEqual({
        content: [{ type: 'text', text: CANNOT_RELOAD_MESSAGE }],
        isError: true,
      });
      expect(callTool).not.toHaveBeenCalled();
    });

    it('keeps its place and its page query scope when the tool input arrives after the result', async () => {
      host.input = undefined;
      manyIssues({ type: 'security', project_id: PROJECT });
      const view = renderView();
      fireEvent.click(view.checkbox('Issue 1'));
      click('Next page');

      host.input = { project_id: PROJECT, type: 'health' };
      view.rerender();
      expect(view.range()).toBe('6–10 of 23');
      expect(
        screen.getByRole('button', { name: 'Review selected (1)' })
      ).not.toBeNull();

      callTool.mockResolvedValue(page({ rows: issues(1, 2), total: 2 }));
      click('Refresh');
      expect(callTool).toHaveBeenCalledWith('app_paginate_issues', {
        project_id: PROJECT,
        type: 'security',
      });
      await settle();
    });
  });
});
