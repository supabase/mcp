import { act, fireEvent, screen, within } from '@testing-library/react';
import { selectionContext } from './selection';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callTool,
  callViewTool,
  cleanupView,
  click,
  deferred,
  delivered,
  FILL_NARROW,
  FIT,
  inView,
  issue,
  issues,
  loadMore,
  page,
  PROJECT,
  renderView,
  resetHost,
  sendMessage,
  settle,
  updateModelContext,
} from './test-harness';
import { host } from './test-host';
import type { Selection } from './selection';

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

    describe('category filter', () => {
      const COUNTS = { all: 23, security: 12, performance: 7, health: 4 };
      const group = () =>
        screen.queryByRole('group', { name: 'Filter issues by category' });
      const option = (name: string | RegExp) =>
        within(group()!).getByRole<HTMLButtonElement>('button', { name });
      const options = () =>
        within(group()!)
          .getAllByRole<HTMLButtonElement>('button')
          .map(
            (button) => button.getAttribute('aria-label') ?? button.textContent
          );
      const pressed = () =>
        within(group()!)
          .getAllByRole('button')
          .filter((button) => button.getAttribute('aria-pressed') === 'true')
          .map(
            (button) => button.getAttribute('aria-label') ?? button.textContent
          );
      const pane = () =>
        document.querySelector<HTMLElement>('[data-slot="list-pane"]')!;

      /** Performance issues `from`–`to`, titled "Perf n". */
      const perf = (from: number, to: number) =>
        Array.from({ length: to - from + 1 }, (_, index) =>
          issue(from + index, {
            category: 'performance',
            title: `Perf ${from + index}`,
          })
        );

      /** `show_issues` delivered 20 of 23 issues of `type`, with the counts. */
      function opened(
        type = 'all',
        counts: Record<string, number | null> = COUNTS
      ) {
        delivered(
          page({ rows: issues(1, 20), total: 23, next_cursor: 'c1', counts }),
          { type, project_id: PROJECT }
        );
      }

      it('is not in the fit layout, which stays as it was', () => {
        host.hostContext = FIT;
        opened();
        const view = renderView();

        expect(group()).toBeNull();
        expect(view.titles()).toHaveLength(5);
        expect(view.range()).toBe('1–5 of 23');
      });

      it('has buttons pressable and labelled', () => {
        opened();
        const view = renderView();

        const filter = group()!;
        expect(options()).toEqual([
          'All, 23 issues',
          'Security, 12 issues',
          'Performance, 7 issues',
          'Health, 4 issues',
        ]);
        for (const button of within(filter).getAllByRole('button')) {
          expect(button.getAttribute('type')).toBe('button');
          expect(button.hasAttribute('aria-pressed')).toBe(true);
        }
      });

      it("starts on the opening data's type", () => {
        host.input = { project_id: PROJECT, type: 'health' };
        opened('security');
        renderView();

        expect(pressed()).toEqual(['Security, 12 issues']);
      });

      it('is disabled, on the tool input type, until the opening result is in', () => {
        host.input = { project_id: PROJECT, type: 'performance' };
        renderView();

        expect(pressed()).toEqual(['Performance']);
        for (const button of within(group()!).getAllByRole<HTMLButtonElement>(
          'button'
        )) {
          expect(button.disabled).toBe(true);
        }
        // The counts are on their way: a placeholder where each will be.
        expect(
          group()!.querySelectorAll('[data-slot="count"][data-state="loading"]')
        ).toHaveLength(4);
      });

      it('loads a category on first visit, and shows it again with no request', async () => {
        opened();
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();

        fireEvent.click(option('Performance, 7 issues'));
        expect(callTool).toHaveBeenCalledTimes(1);
        // It keeps the counts it has, so the server reads only Performance.
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
          project_id: PROJECT,
          type: 'performance',
          counts: false,
        });
        expect(pressed()).toEqual(['Performance, 7 issues']);
        await settle();
        expect(view.titles()).toEqual(perf(21, 27).map((row) => row.title));

        fireEvent.click(option('All, 23 issues'));
        expect(view.titles()).toEqual(issues(1, 20).map((row) => row.title));
        fireEvent.click(option('Performance, 7 issues'));
        expect(view.titles()).toEqual(perf(21, 27).map((row) => row.title));
        expect(callTool).toHaveBeenCalledTimes(1);
      });

      it("appends Load more to the list shown only, with that list's cursor", async () => {
        opened();
        callTool
          .mockResolvedValueOnce(
            page({ rows: perf(21, 40), total: 22, next_cursor: 'p1' })
          )
          .mockResolvedValueOnce(page({ rows: perf(41, 42), total: 22 }));
        const view = renderView();
        fireEvent.click(option('Performance, 7 issues'));
        await settle();

        click('Load more');
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
          project_id: PROJECT,
          type: 'performance',
          cursor: 'p1',
        });
        await settle();
        expect(view.titles()).toHaveLength(22);
        expect(loadMore()).toBeNull();

        fireEvent.click(option('All, 23 issues'));
        expect(view.titles()).toEqual(issues(1, 20).map((row) => row.title));
        callTool.mockResolvedValueOnce(
          page({ rows: issues(21, 23), total: 23 })
        );
        click('Load more');
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
          project_id: PROJECT,
          type: 'all',
          cursor: 'c1',
        });
      });

      it('sends no second request for a category whose first page is on its way', async () => {
        opened();
        const answer = deferred();
        callTool.mockReturnValueOnce(answer.promise);
        const view = renderView();

        fireEvent.click(option('Performance, 7 issues'));
        fireEvent.click(option('All, 23 issues'));
        fireEvent.click(option('Performance, 7 issues'));
        expect(callTool).toHaveBeenCalledTimes(1);
        expect(view.titles()).toEqual([]);
        // A category's first load is not a refresh: no spinner on Refresh,
        // and the counts stay, with no placeholders.
        expect(
          screen
            .getByRole('button', { name: 'Refresh' })
            .querySelector('[data-state="spinning"]')
        ).toBeNull();
        expect(options()).toEqual([
          'All, 23 issues',
          'Security, 12 issues',
          'Performance, 7 issues',
          'Health, 4 issues',
        ]);

        await act(async () =>
          answer.resolve(page({ rows: perf(21, 27), total: 7 }))
        );
        expect(view.titles()).toEqual(perf(21, 27).map((row) => row.title));
      });

      it('files a late answer in its own list, and leaves the list shown alone', async () => {
        opened();
        const answer = deferred();
        callTool.mockReturnValueOnce(answer.promise);
        const view = renderView();
        fireEvent.click(view.checkbox('Issue 2'));

        fireEvent.click(option('Performance, 7 issues'));
        fireEvent.click(option('All, 23 issues'));
        await act(async () =>
          answer.resolve(page({ rows: perf(21, 27), total: 7 }))
        );
        expect(pressed()).toEqual(['All, 23 issues']);
        expect(view.titles()).toEqual(issues(1, 20).map((row) => row.title));
        expect(view.checkbox('Issue 2').checked).toBe(true);
        expect(loadMore()).not.toBeNull();

        fireEvent.click(option('Performance, 7 issues'));
        expect(view.titles()).toEqual(perf(21, 27).map((row) => row.title));
        expect(callTool).toHaveBeenCalledTimes(1);
      });

      it('files a late failure in its own list', async () => {
        opened();
        const answer = deferred();
        callTool.mockReturnValueOnce(
          answer.promise.then(() => {
            throw new Error('Forbidden');
          })
        );
        const view = renderView();

        fireEvent.click(option('Performance, 7 issues'));
        fireEvent.click(option('All, 23 issues'));
        await act(async () => answer.resolve(undefined));
        expect(view.titles()).toHaveLength(20);
        expect(inView().queryByText('Forbidden')).toBeNull();

        fireEvent.click(option('Performance, 7 issues'));
        expect(inView().getByText('Forbidden')).not.toBeNull();
        expect(callTool).toHaveBeenCalledTimes(1);
        // The failure leaves the counts as they were.
        expect(options()).toEqual([
          'All, 23 issues',
          'Security, 12 issues',
          'Performance, 7 issues',
          'Health, 4 issues',
        ]);
      });

      it('clears every list and the counts on Refresh, and reloads the list shown', async () => {
        opened();
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();
        fireEvent.click(option('Performance, 7 issues'));
        await settle();
        fireEvent.click(option('All, 23 issues'));

        const answer = deferred();
        callTool.mockReturnValueOnce(answer.promise);
        click('Refresh');
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
          project_id: PROJECT,
          type: 'all',
        });
        expect(
          screen
            .getByRole('button', { name: 'Refresh' })
            .querySelector('[data-state="spinning"]')
        ).not.toBeNull();
        // No counts until the reloaded page brings them: placeholders.
        expect(options()).toEqual(['All', 'Security', 'Performance', 'Health']);
        expect(
          group()!.querySelectorAll('[data-slot="count"][data-state="loading"]')
        ).toHaveLength(4);

        await act(async () =>
          answer.resolve(
            page({
              rows: issues(1, 2),
              total: 2,
              counts: { all: 3, security: 2, performance: 1, health: 0 },
            })
          )
        );
        expect(options()).toEqual([
          'All, 3 issues',
          'Security, 2 issues',
          'Performance, 1 issue',
          'Health, 0 issues',
        ]);
        expect(view.titles()).toEqual(['Issue 1', 'Issue 2']);

        // Performance was dropped: it loads again, keeping the refreshed
        // counts.
        callTool.mockResolvedValueOnce(page({ rows: perf(30, 30), total: 1 }));
        fireEvent.click(option('Performance, 1 issue'));
        expect(callTool).toHaveBeenCalledTimes(3);
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
          project_id: PROJECT,
          type: 'performance',
          counts: false,
        });
        await settle();
        expect(view.titles()).toEqual(['Perf 30']);
        expect(options()).toEqual([
          'All, 3 issues',
          'Security, 2 issues',
          'Performance, 1 issue',
          'Health, 0 issues',
        ]);
      });

      it("asks again, with counts, when the model refreshes during a category's first load", async () => {
        opened();
        const first = deferred();
        callTool.mockReturnValueOnce(first.promise).mockResolvedValueOnce(
          page({
            rows: perf(21, 22),
            total: 2,
            counts: { all: 2, security: 0, performance: 2, health: 0 },
          })
        );
        const view = renderView();
        fireEvent.click(option('Performance, 7 issues'));

        await callViewTool();
        expect(callTool).toHaveBeenCalledTimes(2);
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
          project_id: PROJECT,
          type: 'performance',
        });
        expect(view.titles()).toEqual(['Perf 21', 'Perf 22']);

        // The first load's answer was overtaken by the refresh's.
        await act(async () =>
          first.resolve(page({ rows: perf(21, 27), total: 7 }))
        );
        expect(view.titles()).toEqual(['Perf 21', 'Perf 22']);
        expect(options()).toEqual([
          'All, 2 issues',
          'Security, 0 issues',
          'Performance, 2 issues',
          'Health, 0 issues',
        ]);
      });

      it('ignores an answer to a request made before the refresh', async () => {
        opened();
        const stale = deferred();
        callTool.mockReturnValueOnce(stale.promise);
        const view = renderView();
        fireEvent.click(option('Performance, 7 issues'));
        fireEvent.click(option('All, 23 issues'));

        const fresh = { all: 2, security: 2, performance: 0, health: 0 };
        callTool.mockResolvedValueOnce(
          page({ rows: issues(1, 2), total: 2, counts: fresh })
        );
        click('Refresh');
        await settle();
        await act(async () =>
          stale.resolve(
            page({
              rows: perf(21, 27),
              total: 7,
              counts: { all: 99, security: 90, performance: 7, health: 2 },
            })
          )
        );
        expect(options()).toEqual([
          'All, 2 issues',
          'Security, 2 issues',
          'Performance, 0 issues',
          'Health, 0 issues',
        ]);

        // Performance asks again, and shows only the new answer.
        const again = deferred();
        callTool.mockReturnValueOnce(again.promise);
        fireEvent.click(option('Performance, 0 issues'));
        expect(callTool).toHaveBeenCalledTimes(3);
        expect(view.titles()).toEqual([]);
        await act(async () => again.resolve(page({ rows: [], total: 0 })));
        expect(inView().getByText('No issues found')).not.toBeNull();
      });

      it('keeps the selection across filters, and the bar counts all of it', async () => {
        opened();
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();
        fireEvent.click(view.checkbox('Issue 1'));

        fireEvent.click(option('Performance, 7 issues'));
        await settle();
        fireEvent.click(view.checkbox('Perf 22'));
        expect(
          screen.getByRole('button', { name: 'Review selected (2)' })
        ).not.toBeNull();

        fireEvent.click(option('All, 23 issues'));
        expect(view.checkbox('Issue 1').checked).toBe(true);
        fireEvent.click(option('Performance, 7 issues'));
        expect(view.checkbox('Perf 22').checked).toBe(true);

        // The issue not in the list shown goes with the review all the same.
        click('Review selected (2)');
        await settle();
        const prompt = sendMessage.mock.lastCall![0];
        expect(prompt).toContain('"title":"Issue 1"');
        expect(prompt).toContain('"title":"Perf 22"');
      });

      it('shares the filter shown with the model, with the selection', async () => {
        opened();
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();
        expect(updateModelContext).not.toHaveBeenCalled();

        fireEvent.click(view.checkbox('Issue 1'));
        const selection: Selection = new Map([['security:check_01', issue(1)]]);
        expect(updateModelContext).toHaveBeenLastCalledWith(
          selectionContext(selection, 'all')
        );

        fireEvent.click(option('Performance, 7 issues'));
        expect(updateModelContext).toHaveBeenLastCalledWith(
          selectionContext(selection, 'performance')
        );
        await settle();

        click('Clear');
        expect(updateModelContext).toHaveBeenLastCalledWith(
          selectionContext(new Map(), 'performance')
        );
      });

      it('hides Health where the counts leave it out', () => {
        opened('all', { all: 19, security: 12, performance: 7 });
        renderView();

        expect(options()).toEqual([
          'All, 19 issues',
          'Security, 12 issues',
          'Performance, 7 issues',
        ]);
      });

      it("hides Health, without counts, where the page's checks say it isn't supported", () => {
        delivered(
          page({
            rows: issues(1, 3),
            total: 3,
            checks: [
              { type: 'security', status: 'complete' },
              { type: 'performance', status: 'complete' },
              { type: 'health', status: 'unsupported' },
            ],
          })
        );
        renderView();

        expect(options()).toEqual(['All', 'Security', 'Performance']);
      });

      it("hides Health, before the result, where the tool's input schema leaves it out", () => {
        host.hostContext = {
          ...FILL_NARROW,
          toolInfo: {
            tool: {
              name: 'show_issues',
              inputSchema: {
                type: 'object',
                properties: {
                  type: { enum: ['all', 'security', 'performance'] },
                },
              },
            },
          },
        };
        renderView();

        expect(options()).toEqual(['All', 'Security', 'Performance']);
      });

      it('keeps a failed category pressable, and shows why its list is empty', async () => {
        opened('all', {
          all: 19,
          security: 12,
          performance: 7,
          health: null,
        });
        callTool.mockResolvedValueOnce(
          page({
            rows: [],
            total: 0,
            checks: [
              {
                type: 'health',
                status: 'unavailable',
                reason: 'Service temporarily unavailable',
              },
            ],
          })
        );
        renderView();

        const health = option('Health, could not be read');
        expect(health.disabled).toBe(false);
        expect(
          health.querySelector('[data-slot="count"][data-state="failed"]')
        ).not.toBeNull();
        fireEvent.click(health);
        await settle();
        expect(
          inView().getByText(
            'Health checks could not be read: Service temporarily unavailable'
          )
        ).not.toBeNull();
        expect(
          inView().getByText(
            'No issues found in the checks that could be read.'
          )
        ).not.toBeNull();
      });

      it('keeps a category that could not be counted so until a refresh, even once its list loads', async () => {
        opened('all', {
          all: 19,
          security: 12,
          performance: 7,
          health: null,
        });
        callTool.mockResolvedValueOnce(
          page({
            rows: [issue(30, { category: 'health', title: 'Health 30' })],
            total: 1,
            checks: [{ type: 'health', status: 'complete' }],
          })
        );
        const view = renderView();

        fireEvent.click(option('Health, could not be read'));
        await settle();
        expect(view.titles()).toEqual(['Health 30']);
        expect(option('Health, could not be read')).not.toBeNull();

        callTool.mockResolvedValueOnce(
          page({
            rows: [issue(30, { category: 'health', title: 'Health 30' })],
            total: 1,
            counts: { all: 20, security: 12, performance: 7, health: 1 },
          })
        );
        click('Refresh');
        await settle();
        expect(option('Health, 1 issue')).not.toBeNull();
      });

      it('shows the counts from the opening result, whichever categories were opened', async () => {
        opened('security');
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        renderView();

        expect(options()).toEqual([
          'All, 23 issues',
          'Security, 12 issues',
          'Performance, 7 issues',
          'Health, 4 issues',
        ]);
        // A page without counts leaves them as they were.
        fireEvent.click(option('Performance, 7 issues'));
        await settle();
        expect(options()).toEqual([
          'All, 23 issues',
          'Security, 12 issues',
          'Performance, 7 issues',
          'Health, 4 issues',
        ]);
      });

      it('scrolls the list pane to the top on another filter and on Refresh', async () => {
        opened();
        callTool.mockResolvedValue(page({ rows: perf(21, 27), total: 7 }));
        renderView();

        pane().scrollTop = 300;
        fireEvent.click(option('Performance, 7 issues'));
        expect(pane().scrollTop).toBe(0);
        await settle();

        pane().scrollTop = 300;
        click('Refresh');
        expect(pane().scrollTop).toBe(0);
        await settle();
      });

      it('goes back to the opened filter in fit, and stays there back in fill', async () => {
        opened();
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();
        fireEvent.click(view.checkbox('Issue 1'));
        fireEvent.click(option('Performance, 7 issues'));
        await settle();
        fireEvent.click(view.checkbox('Perf 21'));

        view.hostContextChanged(FIT);
        expect(group()).toBeNull();
        expect(view.range()).toBe('1–5 of 23');
        expect(view.titles()).toEqual([
          'Issue 1',
          'Issue 2',
          'Issue 3',
          'Issue 4',
          'Issue 5',
        ]);
        // The model no longer hears the Performance filter.
        expect(updateModelContext).toHaveBeenLastCalledWith(
          selectionContext(
            new Map([
              ['security:check_01', issue(1)],
              ['performance:check_21', perf(21, 21)[0]!],
            ])
          )
        );
        fireEvent.click(view.checkbox('Issue 2'));
        expect(updateModelContext).toHaveBeenLastCalledWith(
          selectionContext(
            new Map([
              ['security:check_01', issue(1)],
              ['performance:check_21', perf(21, 21)[0]!],
              ['security:check_02', issue(2)],
            ])
          )
        );

        view.hostContextChanged(FILL_NARROW);
        expect(pressed()).toEqual(['All, 23 issues']);
        expect(view.checkbox('Issue 1').checked).toBe(true);
        // Nothing reloaded, and the user changed filter only once.
        expect(callTool).toHaveBeenCalledTimes(1);
        expect(
          host.tracked
            .filter(({ event }) => event === 'mcp_app_filter_changed')
            .map(({ properties }) => properties)
        ).toEqual([{ type: 'performance', cached: false }]);
      });

      it('drops in fit the selected issues not of the opened type', async () => {
        opened('security');
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();
        fireEvent.click(view.checkbox('Issue 1'));
        fireEvent.click(option('Performance, 7 issues'));
        await settle();
        fireEvent.click(view.checkbox('Perf 21'));

        view.hostContextChanged(FIT);
        expect(view.checkbox('Issue 1').checked).toBe(true);
        expect(
          screen.getByRole('button', { name: 'Review selected (1)' })
        ).not.toBeNull();
        expect(updateModelContext).toHaveBeenLastCalledWith(
          selectionContext(new Map([['security:check_01', issue(1)]]))
        );

        view.hostContextChanged(FILL_NARROW);
        fireEvent.click(option('Performance, 7 issues'));
        expect(view.checkbox('Perf 21').checked).toBe(false);
      });

      it('drops them in fit even when fill was back on the opened type', async () => {
        opened('security');
        callTool.mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();
        fireEvent.click(option('Performance, 7 issues'));
        await settle();
        fireEvent.click(view.checkbox('Perf 21'));
        fireEvent.click(option('Security, 12 issues'));
        fireEvent.click(view.checkbox('Issue 2'));
        expect(
          screen.getByRole('button', { name: 'Review selected (2)' })
        ).not.toBeNull();

        view.hostContextChanged(FIT);
        expect(
          screen.getByRole('button', { name: 'Review selected (1)' })
        ).not.toBeNull();
        expect(updateModelContext).toHaveBeenLastCalledWith(
          selectionContext(new Map([['security:check_02', issue(2)]]))
        );
      });

      it('names the opened type in the fit heading, and not in fill', () => {
        host.hostContext = FIT;
        opened('security');
        const view = renderView();
        expect(
          screen.getByRole('region', { name: 'Security issues' })
        ).not.toBeNull();

        view.hostContextChanged(FILL_NARROW);
        expect(screen.getByRole('region', { name: 'Issues' })).not.toBeNull();
      });

      it('says "Issues" in the fit heading for every category', () => {
        host.hostContext = FIT;
        opened('all');
        renderView();
        expect(screen.getByRole('region', { name: 'Issues' })).not.toBeNull();
      });

      it('names the tool input type in the fit heading until the opening result is in', () => {
        host.hostContext = FIT;
        host.input = { project_id: PROJECT, type: 'health' };
        renderView();
        expect(
          screen.getByRole('region', { name: 'Health issues' })
        ).not.toBeNull();
      });

      it('loads the opened filter again in fit, after a refresh in fill dropped it', async () => {
        opened();
        callTool
          .mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }))
          .mockResolvedValueOnce(page({ rows: perf(21, 27), total: 7 }));
        const view = renderView();
        fireEvent.click(option('Performance, 7 issues'));
        await settle();
        click('Refresh');
        await settle();

        callTool.mockResolvedValueOnce(
          page({ rows: issues(1, 20), total: 23, next_cursor: 'c1' })
        );
        view.hostContextChanged(FIT);
        expect(callTool).toHaveBeenCalledTimes(3);
        expect(callTool).toHaveBeenLastCalledWith('app_paginate_issues', {
          project_id: PROJECT,
          type: 'all',
          counts: false,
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
    });
  });
});
