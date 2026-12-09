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
});
