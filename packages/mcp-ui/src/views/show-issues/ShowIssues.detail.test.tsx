import { fireEvent, screen, within } from '@testing-library/react';
import { ToolCallError } from '../../shared/call-tool';
import { ISSUE_GONE_MESSAGE } from './issue-detail';
import { reviewIssuesPrompt } from './prompts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callTool,
  cleanupView,
  click,
  deferIssue,
  delivered,
  detail,
  details,
  FILL,
  FIT,
  issue,
  issues,
  page,
  PROJECT,
  renderView,
  resetHost,
  sendMessage,
  settle,
  updateModelContext,
} from './test-harness';
import { host } from './test-host';

vi.mock('../../shared/use-mcp-view', async () =>
  (await import('./test-host')).mockUseMcpView()
);

beforeEach(resetHost);
afterEach(cleanupView);

describe('ShowIssues', () => {
  describe('issue detail', () => {
    const DOCS_URL =
      'https://supabase.com/docs/guides/database/database-linter?lint=0013_rls_disabled_in_public';

    /** An object the issue affects: names the user's own things. */
    const object = (n: number) => ({
      id: `object_${n}`,
      resource: {
        type: 'table',
        name: `customer_secrets_${n}`,
        schema: 'private_vault',
      },
      detail: `Table private_vault.customer_secrets_${n} is exposed`,
      severity: 'critical',
    });
    /** `app_get_issue`'s answer for row `n`, with `objects` of `count`. */
    const full = (n: number, objects = 3, count = objects) => ({
      ...issue(n),
      description: `Description ${n}`,
      source: 'lint',
      docs_url: DOCS_URL,
      affected_count: count,
      affected: Array.from({ length: objects }, (_, i) => object(i + 1)),
    });

    const heading = () => within(detail()!).getByRole('heading', { level: 3 });
    const listPane = () =>
      document.querySelector<HTMLElement>('[data-slot="list-pane"]')!;
    const getIssueCalls = () =>
      callTool.mock.calls.filter(([name]) => name === 'app_get_issue');
    const objectNames = () =>
      [...detail()!.querySelectorAll('[data-slot="object-name"]')].map(
        (name) => name.textContent
      );

    beforeEach(() => {
      host.displayModes = ['fullscreen', 'inline'];
      host.hostContext = FILL;
      delivered(page({ rows: issues(1, 5), total: 5 }));
    });

    it('toggles the checkbox from the row body, and opens nothing', () => {
      const view = renderView();
      const row = view.checkbox('Issue 2').closest('.issue-row')!;

      fireEvent.click(row.querySelector('[data-slot="title"]')!);
      expect(view.checkbox('Issue 2').checked).toBe(true);
      expect(detail()).toBeNull();
      expect(getIssueCalls()).toHaveLength(0);
    });

    it('opens the detail from the details button, a sibling of the row body, without toggling', async () => {
      callTool.mockResolvedValueOnce(full(2));
      const view = renderView();
      const segment = details('Issue 2');

      fireEvent.click(segment);
      expect(view.checkbox('Issue 2').checked).toBe(false);
      expect(callTool).toHaveBeenCalledWith('app_get_issue', {
        project_id: PROJECT,
        id: 'check_02',
        category: 'security',
      });
      expect(heading().textContent).toBe('Issue 2');
      expect(document.activeElement).toBe(heading());
      expect(segment.getAttribute('aria-current')).toBe('true');
      expect(details('Issue 1').hasAttribute('aria-current')).toBe(false);
      await settle();
      expect(within(detail()!).getByText('Description 2')).not.toBeNull();
    });

    it('has no details button in fit layout', () => {
      host.hostContext = FIT;
      const view = renderView();
      expect(screen.queryByRole('button', { name: /^Details for/ })).toBeNull();
    });

    it('shows a skeleton while the issue loads, then its content in order', async () => {
      host.openLink = vi.fn();
      const read = deferIssue();
      renderView();

      fireEvent.click(details('Issue 1'));
      // The row's title, severity and category show at once.
      expect(heading().textContent).toBe('Issue 1');
      expect(
        detail()!.querySelector('[data-slot="meta"]')!.textContent
      ).toContain('Security · Error · 3 findings');
      expect(detail()!.getAttribute('aria-busy')).toBe('true');
      expect(detail()!.querySelector('[data-slot="skeleton-body"]')).not.toBe(
        null
      );

      await read.answer(full(1));
      expect(detail()!.hasAttribute('aria-busy')).toBe(false);
      expect(detail()!.querySelector('[data-slot="skeleton-body"]')).toBe(null);
      const first = detail()!.querySelector('[data-slot="object"]')!;
      expect(
        first.querySelector('[data-slot="object-type"]')!.textContent
      ).toBe('table');
      expect(objectNames()[0]).toBe('private_vault.customer_secrets_1');
      expect(
        first.querySelector('[data-slot="object-detail"]')!.textContent
      ).toBe('Table private_vault.customer_secrets_1 is exposed');
    });

    it('shows the first 10 objects, then the rest of the 20 on Show more, then "and N more"', async () => {
      callTool.mockResolvedValueOnce(full(1, 20, 25));
      renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      expect(objectNames()).toHaveLength(10);
      expect(within(detail()!).queryByText('and 5 more')).toBeNull();
      fireEvent.click(
        within(detail()!).getByRole('button', { name: 'Show 10 more' })
      );
      expect(objectNames()).toHaveLength(20);
      expect(
        within(detail()!).queryByRole('button', { name: /^Show/ })
      ).toBeNull();
      // Focus moves to the first object Show more unfolded.
      expect(document.activeElement).toBe(
        detail()!.querySelectorAll('[data-slot="object"]')[10]
      );
      expect(within(detail()!).getByText('and 5 more')).not.toBeNull();
    });

    it('says "and N more" at once when every object sent is shown', async () => {
      callTool.mockResolvedValueOnce(full(1, 4, 9));
      renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      expect(objectNames()).toHaveLength(4);
      expect(within(detail()!).getByText('and 5 more')).not.toBeNull();
    });

    it('opens the docs link through the host', async () => {
      const openLink = vi.fn<(url: string) => void>();
      host.openLink = openLink;
      callTool.mockResolvedValueOnce(full(1));
      renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      const link = within(detail()!).getByRole('link', {
        name: 'Read the docs',
      });
      expect(link.getAttribute('href')).toBe(DOCS_URL);
      fireEvent.click(link);
      expect(openLink).toHaveBeenCalledWith(DOCS_URL);
    });

    it('offers the docs link to copy on a host that cannot open links', async () => {
      callTool.mockResolvedValueOnce(full(1));
      renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      expect(within(detail()!).queryByRole('link')).toBeNull();
      expect(
        within(detail()!).getByRole('button', { name: 'Copy Docs link' })
      ).not.toBeNull();
    });

    it('goes Back to the list, focus on the details button and the list where it was', async () => {
      callTool.mockResolvedValueOnce(full(3));
      renderView();
      const pane = listPane();
      pane.scrollTop = 300;

      fireEvent.click(details('Issue 3'));
      await settle();
      // The list pane stays in place under the detail, rows and all.
      expect(listPane()).toBe(pane);

      click('Back to issues');
      expect(detail()).toBeNull();
      expect(
        screen.queryByRole('button', { name: 'Back to issues' })
      ).toBeNull();
      expect(listPane()).toBe(pane);
      expect(pane.scrollTop).toBe(300);
      expect(document.activeElement).toBe(details('Issue 3'));
    });

    it('shows a failed load inline with Retry, and the list stays usable', async () => {
      callTool.mockRejectedValueOnce(new Error('The connection was lost.'));
      const view = renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      expect(
        within(detail()!).getByText(
          "Details couldn't be loaded. Try again, or ask the assistant about this issue."
        )
      ).not.toBeNull();
      fireEvent.click(view.checkbox('Issue 4'));
      expect(view.checkbox('Issue 4').checked).toBe(true);
      expect(
        screen.getByRole('button', { name: 'Review selected (1)' })
      ).not.toBeNull();

      callTool.mockResolvedValueOnce(full(1));
      fireEvent.click(within(detail()!).getByRole('button', { name: 'Retry' }));
      expect(getIssueCalls()).toHaveLength(2);
      await settle();
      expect(within(detail()!).getByText('Description 1')).not.toBeNull();
    });

    it('says the issue may have been fixed when the server no longer reports it', async () => {
      callTool.mockRejectedValueOnce(
        new ToolCallError(
          'The project has no issue "check_01".',
          'issue_not_found'
        )
      );
      renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      expect(within(detail()!).getByText(ISSUE_GONE_MESSAGE)).not.toBeNull();
      // Asking again can't help: Refresh, in the header, is the way on.
      expect(
        within(detail()!).queryByRole('button', { name: 'Retry' })
      ).toBeNull();
    });

    it('reads each issue once, until a refresh', async () => {
      callTool.mockResolvedValueOnce(full(1));
      renderView();
      fireEvent.click(details('Issue 1'));
      await settle();
      click('Back to issues');
      fireEvent.click(details('Issue 1'));
      expect(getIssueCalls()).toHaveLength(1);
      expect(within(detail()!).getByText('Description 1')).not.toBeNull();

      // Refresh closes the detail and forgets what was read.
      callTool.mockResolvedValueOnce(page({ rows: issues(1, 5), total: 5 }));
      click('Refresh');
      expect(detail()).toBeNull();
      await settle();
      callTool.mockResolvedValueOnce(full(1));
      fireEvent.click(details('Issue 1'));
      expect(getIssueCalls()).toHaveLength(2);
    });

    it('shows the issue open, not a late answer for another', async () => {
      const first = deferIssue();
      const second = deferIssue();
      renderView();

      fireEvent.click(details('Issue 1'));
      fireEvent.click(details('Issue 2'));
      expect(heading().textContent).toBe('Issue 2');
      await first.answer(full(1));
      expect(heading().textContent).toBe('Issue 2');
      expect(within(detail()!).queryByText('Description 1')).toBeNull();
      expect(detail()!.getAttribute('aria-busy')).toBe('true');

      await second.answer(full(2));
      expect(within(detail()!).getByText('Description 2')).not.toBeNull();
      // Issue 1's answer was kept: opening it again asks for nothing.
      fireEvent.click(details('Issue 1'));
      expect(within(detail()!).getByText('Description 1')).not.toBeNull();
      expect(getIssueCalls()).toHaveLength(2);
    });

    it('drops an answer that arrives after a refresh', async () => {
      const read = deferIssue();
      renderView();
      fireEvent.click(details('Issue 1'));

      callTool.mockResolvedValueOnce(page({ rows: issues(1, 5), total: 5 }));
      click('Refresh');
      await settle();
      await read.answer(full(1));
      expect(detail()).toBeNull();

      // Opened again, it is read again: the stale answer was not kept.
      callTool.mockReturnValueOnce(new Promise(() => {}));
      fireEvent.click(details('Issue 1'));
      expect(getIssueCalls()).toHaveLength(2);
      expect(detail()!.getAttribute('aria-busy')).toBe('true');
    });

    it('stays open across a filter change', async () => {
      delivered(
        page({
          rows: issues(1, 5),
          total: 5,
          counts: { all: 5, security: 5, performance: 0, health: 0 },
        })
      );
      callTool.mockResolvedValueOnce(full(1));
      renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      callTool.mockResolvedValueOnce(page({ rows: [], total: 0 }));
      fireEvent.click(screen.getByRole('button', { name: /^Performance/ }));
      await settle();
      expect(heading().textContent).toBe('Issue 1');
    });

    it('closes when the view returns to fit layout, and stays closed back in fill', async () => {
      callTool.mockResolvedValueOnce(full(1));
      const view = renderView();
      fireEvent.click(details('Issue 1'));
      await settle();

      view.hostContextChanged(FIT);
      expect(detail()).toBeNull();
      view.hostContextChanged(FILL);
      expect(detail()).toBeNull();
      expect(getIssueCalls()).toHaveLength(1);
    });

    it("draws fit's first frame with the opened list and no detail", async () => {
      callTool
        .mockResolvedValueOnce(full(1))
        .mockResolvedValueOnce(page({ rows: [], total: 0 }));
      const frames: {
        layout: string | null;
        detail: boolean;
        titles: string[];
      }[] = [];
      const view = renderView({
        onCommit: () =>
          frames.push({
            layout: document
              .querySelector('section')!
              .getAttribute('data-layout'),
            detail: detail() !== null,
            titles: [
              ...document.querySelectorAll('.issue-row [data-slot="title"]'),
            ].map((title) => String(title.textContent)),
          }),
      });
      fireEvent.click(details('Issue 1'));
      await settle();
      fireEvent.click(screen.getByRole('button', { name: /^Performance/ }));
      await settle();
      expect(heading().textContent).toBe('Issue 1');

      frames.length = 0;
      view.hostContextChanged(FIT);
      expect(frames).toEqual([
        {
          layout: null,
          detail: false,
          titles: ['Issue 1', 'Issue 2', 'Issue 3', 'Issue 4', 'Issue 5'],
        },
      ]);
    });

    it('adds to and removes from the selection, in step with the row and the selection bar', async () => {
      callTool.mockResolvedValueOnce(full(2));
      const view = renderView();
      fireEvent.click(details('Issue 2'));
      await settle();
      const actions = within(detail()!);

      fireEvent.click(
        actions.getByRole('button', { name: 'Add to selection' })
      );
      expect(view.checkbox('Issue 2').checked).toBe(true);
      expect(
        screen.getByRole('button', { name: 'Review selected (1)' })
      ).not.toBeNull();

      fireEvent.click(view.checkbox('Issue 2'));
      expect(
        actions.getByRole('button', { name: 'Add to selection' })
      ).not.toBeNull();
      fireEvent.click(
        actions.getByRole('button', { name: 'Add to selection' })
      );
      fireEvent.click(
        actions.getByRole('button', { name: 'Remove from selection' })
      );
      expect(view.checkbox('Issue 2').checked).toBe(false);
      expect(
        screen.getByRole('button', { name: 'Review selected' })
      ).not.toBeNull();
    });

    it('sends the follow-up prompt for this issue alone on Review this issue, keeping the selection', async () => {
      callTool.mockResolvedValueOnce(full(2));
      const view = renderView();
      fireEvent.click(view.checkbox('Issue 4'));
      fireEvent.click(details('Issue 2'));
      await settle();

      fireEvent.click(
        within(detail()!).getByRole('button', { name: 'Review this issue' })
      );
      await settle();
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(sendMessage).toHaveBeenCalledWith(
        reviewIssuesPrompt({ project: { id: PROJECT } }, [issue(2)])
      );
      expect(within(detail()!).getByText('Handed to chat')).not.toBeNull();
      // The selection bar's own result line is for its own review only.
      expect(
        within(view.section().querySelector('footer')!).queryByText(
          'Handed to chat'
        )
      ).toBeNull();
      expect(view.checkbox('Issue 4').checked).toBe(true);
    });

    it('shares no affected object with the model, and tracks none', async () => {
      callTool.mockResolvedValueOnce(full(2, 20, 25));
      const view = renderView();
      fireEvent.click(details('Issue 2'));
      await settle();
      fireEvent.click(
        within(detail()!).getByRole('button', { name: 'Show 10 more' })
      );
      fireEvent.click(
        within(detail()!).getByRole('button', { name: 'Add to selection' })
      );
      fireEvent.click(view.checkbox('Issue 3'));
      fireEvent.click(
        within(detail()!).getByRole('button', { name: 'Review this issue' })
      );
      await settle();

      expect(updateModelContext).toHaveBeenCalled();
      const shared = JSON.stringify([
        updateModelContext.mock.calls,
        sendMessage.mock.calls,
        host.tracked,
      ]);
      for (const text of ['customer_secrets', 'private_vault', 'Description']) {
        expect(shared).not.toContain(text);
      }
    });
  });
});
