import { fireEvent, screen, within } from '@testing-library/react';
import {
  EmptyMessageError,
  MessageTooLongError,
} from '../../shared/send-message';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callTool,
  callViewTool,
  cleanupView,
  click,
  delivered,
  detail,
  FILL,
  issue,
  issues,
  manyIssues,
  page,
  renderView,
  resetHost,
  sendMessage,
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
  describe('telemetry', () => {
    const tracked = (event: string) =>
      host.tracked
        .filter((entry) => entry.event === event)
        .map((entry) => entry.properties);

    it('tracks a sent review with the count and de-duplicated lint names', async () => {
      delivered(
        page({
          rows: [
            issue(1),
            issue(1, { category: 'performance', title: 'Issue 1 perf' }),
            issue(2),
          ],
          total: 3,
        })
      );
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      fireEvent.click(view.checkbox('Issue 1 perf'));
      fireEvent.click(view.checkbox('Issue 2'));
      click('Review selected (3)');
      await settle();

      expect(tracked('mcp_app_followup_sent')).toEqual([
        {
          action: 'review_selected',
          outcome: 'sent',
          selected_count: 3,
          lint_names: ['check_01', 'check_02'],
        },
      ]);
    });

    it.each([
      ['refused', new Error('The assistant did not accept the message.')],
      ['invalid', new MessageTooLongError()],
      ['invalid', new EmptyMessageError()],
    ])('tracks a %s review', async (outcome, error) => {
      manyIssues();
      sendMessage.mockRejectedValue(error);
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      click('Review selected (1)');
      await settle();

      expect(tracked('mcp_app_followup_sent')).toEqual([
        {
          action: 'review_selected',
          outcome,
          selected_count: 1,
          lint_names: ['check_01'],
        },
      ]);
    });

    it('tracks no review where the host takes no messages', () => {
      host.sendMessage = undefined;
      manyIssues();
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
      expect(tracked('mcp_app_followup_sent')).toEqual([]);
    });

    it('tracks the Refresh button as a user refresh once it settles', async () => {
      manyIssues();
      callTool.mockResolvedValue(
        page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
      );
      renderView();

      click('Refresh');
      // A second press while the first page loads starts nothing.
      click('Refresh');
      expect(tracked('mcp_app_view_refreshed')).toEqual([]);
      await settle();

      expect(tracked('mcp_app_view_refreshed')).toEqual([
        { trigger: 'user', outcome: 'success' },
      ]);
    });

    it('tracks a failed refresh as an error', async () => {
      manyIssues();
      callTool.mockRejectedValue(new Error('Forbidden'));
      renderView();

      click('Refresh');
      await settle();

      expect(tracked('mcp_app_view_refreshed')).toEqual([
        { trigger: 'user', outcome: 'error' },
      ]);
    });

    it('tracks refresh_issues_view as an agent refresh', async () => {
      manyIssues();
      callTool.mockResolvedValue(page({ rows: issues(1, 21), total: 21 }));
      renderView();

      await callViewTool();
      await settle();

      expect(tracked('mcp_app_view_refreshed')).toEqual([
        { trigger: 'agent', outcome: 'success' },
      ]);
    });

    it.each([
      ['user', async () => click('Refresh')],
      ['agent', async () => void (await callViewTool())],
    ])(
      'tracks an error for a refresh by the %s when no check could be read',
      async (trigger, refresh) => {
        manyIssues();
        callTool.mockResolvedValue(
          page({
            rows: [],
            total: 0,
            checks: [
              { type: 'security', status: 'unavailable', reason: 'Down' },
              { type: 'performance', status: 'unsupported' },
              { type: 'health', status: 'unavailable', reason: 'Down' },
            ],
          })
        );
        renderView();

        await refresh();
        await settle();

        expect(tracked('mcp_app_view_refreshed')).toEqual([
          { trigger, outcome: 'error' },
        ]);
      }
    );

    it('tracks a refresh as a success when some checks could be read', async () => {
      manyIssues();
      callTool.mockResolvedValue(
        page({
          rows: issues(1, 2),
          total: 2,
          checks: [
            { type: 'security', status: 'complete' },
            { type: 'health', status: 'unavailable', reason: 'Down' },
          ],
        })
      );
      renderView();

      click('Refresh');
      await settle();

      expect(tracked('mcp_app_view_refreshed')).toEqual([
        { trigger: 'user', outcome: 'success' },
      ]);
    });

    it('tracks a refresh under the view instance it started in', async () => {
      manyIssues();
      callTool.mockResolvedValue(
        page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
      );
      renderView();

      click('Refresh');
      // A newer tool result arrives while the refresh is in flight.
      host.viewInstanceId = 'inst-2';
      await settle();

      expect(
        host.tracked
          .filter((entry) => entry.event === 'mcp_app_view_refreshed')
          .map((entry) => entry.viewInstanceId)
      ).toEqual(['inst-1']);
    });

    it('tracks a review under the view instance it was sent from', async () => {
      manyIssues();
      const { promise, resolve: resolveSend } = deferred<void>();
      sendMessage.mockReturnValue(promise);
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      click('Review selected (1)');
      // A newer tool result arrives while the message is being sent.
      host.viewInstanceId = 'inst-2';
      resolveSend();
      await settle();

      expect(
        host.tracked
          .filter((entry) => entry.event === 'mcp_app_followup_sent')
          .map((entry) => entry.viewInstanceId)
      ).toEqual(['inst-1']);
    });

    it('tracks nothing for paging, even to a new server page', async () => {
      manyIssues();
      callTool.mockResolvedValue(page({ rows: issues(21, 23), total: 23 }));
      renderView();

      for (let i = 0; i < 4; i++) click('Next page');
      await settle();
      click('Previous page');

      expect(callTool).toHaveBeenCalledTimes(1);
      expect(host.tracked).toEqual([]);
    });

    it('tracks selecting and deselecting an issue, but not Clear', () => {
      delivered(
        page({
          rows: [
            issue(1, {
              category: 'performance',
              severity: 'warning',
              affected_count: 7,
            }),
            issue(2),
          ],
          total: 2,
        })
      );
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      fireEvent.click(view.checkbox('Issue 2'));
      fireEvent.click(view.checkbox('Issue 1'));
      click('Clear');

      expect(tracked('mcp_app_issue_selected')).toEqual([
        {
          lint_name: 'check_01',
          category: 'performance',
          severity: 'warning',
          affected_count: 7,
          selected_count: 1,
          selected: true,
        },
        {
          lint_name: 'check_02',
          category: 'security',
          severity: 'critical',
          affected_count: 3,
          selected_count: 2,
          selected: true,
        },
        {
          lint_name: 'check_01',
          category: 'performance',
          severity: 'warning',
          affected_count: 7,
          selected_count: 1,
          selected: false,
        },
      ]);
      expect(host.tracked.map((entry) => entry.event)).toEqual([
        'mcp_app_issue_selected',
        'mcp_app_issue_selected',
        'mcp_app_issue_selected',
      ]);
    });

    it('tracks no toggle while a review is sent', () => {
      manyIssues();
      sendMessage.mockReturnValue(new Promise<void>(() => {}));
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      click('Review selected (1)');
      fireEvent.click(view.checkbox('Issue 2'));

      expect(tracked('mcp_app_issue_selected')).toHaveLength(1);
    });

    describe('display mode', () => {
      it('sends the display mode on a selection, a review and a refresh, as it is at each', async () => {
        manyIssues();
        callTool.mockResolvedValue(
          page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
        );
        host.hostContext = { displayMode: 'inline' };
        const view = renderView();

        fireEvent.click(view.checkbox('Issue 1'));
        click('Refresh');
        await settle();
        // The host shows the view in fullscreen now.
        view.hostContextChanged({ displayMode: 'fullscreen' });
        fireEvent.click(view.checkbox('Issue 2'));
        click('Review selected (2)');
        await settle();

        expect(
          host.tracked.map(({ event, properties }) => [
            event,
            (properties as { display_mode?: string }).display_mode,
          ])
        ).toEqual([
          ['mcp_app_issue_selected', 'inline'],
          ['mcp_app_view_refreshed', 'inline'],
          ['mcp_app_issue_selected', 'fullscreen'],
          ['mcp_app_followup_sent', 'fullscreen'],
        ]);
      });

      it('sends the mode a review and a refresh started in, not the one they settle in', async () => {
        manyIssues();
        const { promise: sent, resolve: resolveSend } = deferred<void>();
        sendMessage.mockReturnValue(sent);
        const { promise: refreshed, resolve: answerRefresh } = deferred();
        callTool.mockReturnValue(refreshed);
        host.hostContext = { displayMode: 'inline' };
        const view = renderView();

        fireEvent.click(view.checkbox('Issue 1'));
        click('Review selected (1)');
        click('Refresh');
        view.hostContextChanged({ displayMode: 'fullscreen' });
        resolveSend();
        answerRefresh(
          page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
        );
        await settle();

        expect(tracked('mcp_app_followup_sent')).toEqual([
          expect.objectContaining({ display_mode: 'inline' }),
        ]);
        expect(tracked('mcp_app_view_refreshed')).toEqual([
          expect.objectContaining({ display_mode: 'inline' }),
        ]);
      });
    });

    describe('fill layout', () => {
      const filter = (name: RegExp) =>
        fireEvent.click(
          within(
            screen.getByRole('group', { name: 'Filter issues by category' })
          ).getByRole('button', { name })
        );
      const details = (title: string) =>
        fireEvent.click(
          screen.getByRole('button', { name: `Details for ${title}` })
        );

      beforeEach(() => {
        host.displayModes = ['fullscreen', 'inline'];
        host.hostContext = FILL;
      });

      it('tracks each filter change, and whether its list was cached', async () => {
        delivered(
          page({
            rows: issues(1, 5),
            total: 5,
            counts: { all: 5, security: 5, performance: 2, health: 0 },
          })
        );
        callTool.mockResolvedValueOnce(
          page({
            rows: [issue(6, { category: 'performance' })],
            total: 1,
          })
        );
        renderView();

        filter(/^Performance/);
        await settle();
        filter(/^All/);
        filter(/^Performance/);

        expect(tracked('mcp_app_filter_changed')).toEqual([
          { type: 'performance', cached: false },
          { type: 'all', cached: true },
          { type: 'performance', cached: true },
        ]);
        expect(callTool).toHaveBeenCalledTimes(1);
      });

      it('tracks each detail opened, read or cached, with the issue fields only', async () => {
        delivered(
          page({
            rows: [
              issue(1, { id: 'rls_disabled_in_public' }),
              issue(2, {
                id: 'custom_check_private.secret_table',
                category: 'performance',
                severity: 'warning',
              }),
            ],
            total: 2,
          })
        );
        callTool.mockImplementation(async (_name, args) => ({
          ...issue(args.id === 'rls_disabled_in_public' ? 1 : 2),
          id: args.id,
          category: args.category,
          description: 'Table private.secret_table is exposed',
          source: 'lint',
          affected: [],
        }));
        renderView();

        details('Issue 1');
        await settle();
        click('Back to issues');
        details('Issue 2');
        await settle();
        click('Back to issues');
        // Read already: opened again from the cache, and still tracked.
        details('Issue 1');

        expect(tracked('mcp_app_issue_detail_opened')).toEqual([
          {
            lint_name: 'rls_disabled_in_public',
            category: 'security',
            severity: 'critical',
          },
          {
            // The view redacts it when it sends (see `telemetry.ts`).
            lint_name: 'custom_check_private.secret_table',
            category: 'performance',
            severity: 'warning',
          },
          {
            lint_name: 'rls_disabled_in_public',
            category: 'security',
            severity: 'critical',
          },
        ]);
        expect(
          callTool.mock.calls.filter(([name]) => name === 'app_get_issue')
        ).toHaveLength(2);
      });

      it('tracks a review from the detail as one selected issue, and one from the selection bar by its selection', async () => {
        delivered(page({ rows: issues(1, 5), total: 5 }));
        callTool.mockResolvedValueOnce({
          ...issue(2),
          description: 'Description 2',
          source: 'lint',
          affected: [],
        });
        const view = renderView();

        details('Issue 2');
        await settle();
        fireEvent.click(
          within(detail()!).getByRole('button', { name: 'Review this issue' })
        );
        await settle();
        fireEvent.click(view.checkbox('Issue 4'));
        fireEvent.click(view.checkbox('Issue 5'));
        click('Review selected (2)');
        await settle();

        expect(tracked('mcp_app_followup_sent')).toEqual([
          {
            action: 'review_selected',
            outcome: 'sent',
            selected_count: 1,
            lint_names: ['check_02'],
            display_mode: 'fullscreen',
          },
          {
            action: 'review_selected',
            outcome: 'sent',
            selected_count: 2,
            lint_names: ['check_04', 'check_05'],
            display_mode: 'fullscreen',
          },
        ]);
      });

      it('tracks a review from the detail that the host refuses', async () => {
        delivered(page({ rows: issues(1, 5), total: 5 }));
        callTool.mockResolvedValueOnce({
          ...issue(2),
          description: 'Description 2',
          source: 'lint',
          affected: [],
        });
        sendMessage.mockRejectedValue(new Error('Refused.'));
        renderView();

        details('Issue 2');
        await settle();
        fireEvent.click(
          within(detail()!).getByRole('button', { name: 'Review this issue' })
        );
        await settle();

        expect(tracked('mcp_app_followup_sent')).toEqual([
          expect.objectContaining({
            action: 'review_selected',
            outcome: 'refused',
          }),
        ]);
      });
    });
  });
});
