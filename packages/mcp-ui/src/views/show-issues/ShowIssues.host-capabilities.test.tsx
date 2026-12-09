import { fireEvent, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanupView,
  click,
  delivered,
  inView,
  issues,
  manyIssues,
  page,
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
  describe('host without messages', () => {
    it('offers checkboxes when the host shares the selection with the model', () => {
      host.sendMessage = undefined;
      manyIssues();
      const view = renderView();

      expect(inView().getAllByRole('checkbox')).toHaveLength(5);
      fireEvent.click(view.checkbox('Issue 1'));
      expect(updateModelContext).toHaveBeenCalledTimes(1);
      expect(screen.getByRole('button', { name: 'Clear' })).not.toBeNull();
    });

    it('replaces the Review button with a hint', () => {
      host.sendMessage = undefined;
      manyIssues();
      const view = renderView();

      fireEvent.click(view.checkbox('Issue 1'));
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
      const footer = view.section().querySelector('footer')!;
      expect(
        within(footer).getByText(
          'The assistant can see the issues you select. Ask it about them in the chat.'
        )
      ).not.toBeNull();
    });
  });
  describe('host that takes messages but not model context', () => {
    it('offers checkboxes and the Review button', () => {
      host.updateModelContext = undefined;
      manyIssues();
      const view = renderView();

      expect(inView().getAllByRole('checkbox')).toHaveLength(5);
      fireEvent.click(view.checkbox('Issue 1'));
      click('Review selected (1)');
      expect(sendMessage).toHaveBeenCalledTimes(1);
    });
  });

  describe('host that takes neither messages nor model context', () => {
    beforeEach(() => {
      host.sendMessage = undefined;
      host.updateModelContext = undefined;
    });

    it('lists the issues without checkboxes or anything to do with a selection', () => {
      manyIssues();
      const view = renderView();

      expect(view.titles()).toHaveLength(5);
      expect(
        inView().getAllByText('Security · Error · 3 findings')
      ).toHaveLength(5);
      expect(inView().queryAllByRole('checkbox')).toEqual([]);
      expect(
        view.section().querySelector('[aria-labelledby$="-title"]')
      ).toBeNull();
      expect(view.section().querySelector('.selection-bar')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Clear' })).toBeNull();
      expect(screen.queryByRole('button', { name: /^Review/ })).toBeNull();
      // The pager stays.
      expect(view.range()).toBe('1–5 of 23');
    });

    it('has no footer on a single page', () => {
      delivered(page({ rows: issues(1, 2), total: 2 }));
      const view = renderView();

      expect(view.titles()).toEqual(['Issue 1', 'Issue 2']);
      expect(view.section().querySelector('footer')).toBeNull();
    });
  });

  describe('display modes', () => {
    const requestDisplayMode =
      vi.fn<(params: { mode: string }) => Promise<{ mode: string }>>();
    const expandButton = () => screen.queryByRole('button', { name: 'Expand' });

    beforeEach(() => {
      requestDisplayMode
        .mockReset()
        .mockImplementation(async ({ mode }) => ({ mode }));
      host.app = { requestDisplayMode };
      host.hostContext = {
        displayMode: 'inline',
        availableDisplayModes: ['inline', 'fullscreen'],
      };
      manyIssues();
    });

    it('flag off: no expand button, even where the host offers fullscreen', async () => {
      host.displayModes = ['inline'];
      renderView();
      await settle();

      expect(expandButton()).toBeNull();
      expect(requestDisplayMode).not.toHaveBeenCalled();
    });

    it('flag on: an expand button, and no request on load', async () => {
      host.displayModes = ['fullscreen', 'inline'];
      const view = renderView();
      await settle();
      view.rerender();
      await settle();

      const expand = expandButton()!;
      expect(expand).not.toBeNull();
      expect(requestDisplayMode).not.toHaveBeenCalled();
    });

    it('asks the host for fullscreen only on a click', async () => {
      host.displayModes = ['fullscreen', 'inline'];
      renderView();

      click('Expand');
      await settle();
      expect(requestDisplayMode).toHaveBeenCalledTimes(1);
      expect(requestDisplayMode).toHaveBeenCalledWith({ mode: 'fullscreen' });
      // In fullscreen there is nothing left to expand to.
      expect(expandButton()).toBeNull();
    });

    it('stays inline, still expandable, when the host declines', async () => {
      host.displayModes = ['fullscreen', 'inline'];
      requestDisplayMode.mockResolvedValue({ mode: 'inline' });
      const view = renderView();

      click('Expand');
      await settle();
      expect(requestDisplayMode).toHaveBeenCalledTimes(1);
      expect(expandButton()).not.toBeNull();
      // Today's inline list, unchanged.
      expect(view.titles()).toHaveLength(5);
      expect(view.range()).toBe('1–5 of 23');
    });

    it('no expand button when the host does not offer fullscreen', () => {
      host.displayModes = ['fullscreen', 'inline'];
      host.hostContext = {
        displayMode: 'inline',
        availableDisplayModes: ['inline'],
      };
      renderView();

      expect(expandButton()).toBeNull();
    });

    it('no expand button once the host shows the view in fullscreen', () => {
      host.displayModes = ['fullscreen', 'inline'];
      host.hostContext = {
        displayMode: 'fullscreen',
        availableDisplayModes: ['inline', 'fullscreen'],
      };
      renderView();

      expect(expandButton()).toBeNull();
      expect(requestDisplayMode).not.toHaveBeenCalled();
    });
  });
});
