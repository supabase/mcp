import { fireEvent } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reviewIssuesPrompt } from './prompts';
import { selectionContext } from './selection';
import {
  callTool,
  callViewTool,
  cleanupView,
  click,
  deferred,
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
} from './test-harness';

vi.mock('../../shared/use-mcp-view', async () =>
  (await import('./test-host')).mockUseMcpView()
);

beforeEach(resetHost);
afterEach(cleanupView);

describe('ShowIssues selection across refreshes', () => {
  it('shares refreshed counts and titles only when they change', async () => {
    const other = issue(1, { category: 'health', title: 'Health' });
    delivered(page({ rows: [issue(1), other] }));
    const view = renderView();
    fireEvent.click(view.checkbox('Health'));
    fireEvent.click(view.checkbox('Issue 1'));
    updateModelContext.mockClear();

    const updated = issue(1, { affected_count: 1 });
    const renamed = { ...other, title: 'Connection health' };
    callTool.mockResolvedValue(page({ rows: [updated, renamed] }));
    click('Refresh');
    await settle();
    expect(view.checkbox('Issue 1').checked).toBe(true);
    expect(view.checkbox('Connection health').checked).toBe(true);
    expect(inView().getByText('Security · Error · 1 finding')).not.toBeNull();
    expect(updateModelContext).toHaveBeenCalledWith(
      selectionContext(
        new Map([
          ['health:check_01', renamed],
          ['security:check_01', updated],
        ])
      )
    );

    click('Refresh');
    await settle();
    expect(updateModelContext).toHaveBeenCalledTimes(1);
  });

  it('reviews the new severity when a selected issue moves to a later page', async () => {
    manyIssues();
    const view = renderView();
    fireEvent.click(view.checkbox('Issue 1'));
    const updated = issue(1, { severity: 'warning' });
    callTool
      .mockResolvedValueOnce(
        page({ rows: issues(2, 21), total: 23, next_cursor: 'c2' })
      )
      .mockResolvedValueOnce(
        page({ rows: [...issues(22, 23), updated], total: 23 })
      );
    await callViewTool();
    expect(updateModelContext).toHaveBeenCalledTimes(1);

    for (let i = 0; i < 4; i++) click('Next page');
    await settle();
    expect(view.checkbox('Issue 1').checked).toBe(true);
    click('Review selected (1)');
    await settle();
    expect(sendMessage).toHaveBeenCalledWith(
      reviewIssuesPrompt({ project: { id: PROJECT } }, [updated])
    );
  });

  it('keeps the shared selection frozen through a refresh until Review succeeds', async () => {
    delivered(page({ rows: [issue(1)] }));
    const sending = deferred<void>();
    sendMessage.mockReturnValueOnce(sending.promise);
    const view = renderView();
    fireEvent.click(view.checkbox('Issue 1'));
    click('Review selected (1)');
    updateModelContext.mockClear();

    const updated = issue(1, { severity: 'warning', title: 'Updated' });
    callTool.mockResolvedValueOnce(page({ rows: [updated] }));
    click('Refresh');
    await settle();
    expect(view.checkbox('Updated').checked).toBe(true);
    expect(view.checkbox('Updated').disabled).toBe(true);
    expect(updateModelContext).not.toHaveBeenCalled();

    sending.resolve();
    await settle();
    expect(view.checkbox('Updated').checked).toBe(false);
    expect(updateModelContext).toHaveBeenCalledTimes(1);
    expect(updateModelContext).toHaveBeenCalledWith({ content: [] });
  });

  it('shares the refreshed selection on Review failure and retries with it', async () => {
    delivered(page({ rows: issues(1, 2) }));
    const sending = deferred<void>();
    sendMessage.mockReturnValueOnce(sending.promise);
    const view = renderView();
    fireEvent.click(view.checkbox('Issue 1'));
    fireEvent.click(view.checkbox('Issue 2'));
    click('Review selected (2)');
    const context = { project: { id: PROJECT } };
    expect(sendMessage).toHaveBeenCalledWith(
      reviewIssuesPrompt(context, issues(1, 2))
    );
    updateModelContext.mockClear();

    // Each selection reappears on a different refresh while sending.
    const first = issue(1, { severity: 'warning' });
    const second = issue(2, { title: 'Renamed' });
    for (const row of [first, second]) {
      callTool.mockResolvedValueOnce(page({ rows: [row] }));
      await callViewTool();
    }
    expect(updateModelContext).not.toHaveBeenCalled();

    sending.reject(new Error('Refused'));
    await settle();
    expect(updateModelContext).toHaveBeenCalledTimes(1);
    expect(updateModelContext).toHaveBeenCalledWith(
      selectionContext(
        new Map([
          ['security:check_01', first],
          ['security:check_02', second],
        ])
      )
    );
    click('Review selected (2)');
    await settle();
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage).toHaveBeenLastCalledWith(
      reviewIssuesPrompt(context, [first, second])
    );
  });

  it('ignores a refresh that would share a selection after unmount', async () => {
    delivered(page({ rows: [issue(1)] }));
    const refresh = deferred();
    callTool.mockReturnValueOnce(refresh.promise);
    const view = renderView();
    fireEvent.click(view.checkbox('Issue 1'));
    click('Refresh');
    view.unmount();
    updateModelContext.mockClear();

    refresh.resolve(page({ rows: [issue(1, { severity: 'warning' })] }));
    await settle();
    expect(updateModelContext).not.toHaveBeenCalled();
  });

  it('does not clear shared context when Review succeeds after unmount', async () => {
    delivered(page({ rows: [issue(1)] }));
    const sending = deferred<void>();
    sendMessage.mockReturnValueOnce(sending.promise);
    const view = renderView();
    fireEvent.click(view.checkbox('Issue 1'));
    click('Review selected (1)');
    view.unmount();
    updateModelContext.mockClear();

    sending.resolve();
    await settle();
    expect(updateModelContext).not.toHaveBeenCalled();
  });
});
