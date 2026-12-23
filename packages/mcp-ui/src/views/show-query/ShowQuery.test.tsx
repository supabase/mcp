import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ToolCallState } from '../../shared/use-mcp-view';
import { VIEW_DATA_META_KEY } from '@supabase/mcp-server-supabase/apps-meta-keys';
import { ShowQuery } from './ShowQuery';

const { host } = vi.hoisted(() => ({
  host: {
    toolCall: { status: 'loading' } as ToolCallState<unknown>,
    callToolForResult: undefined as
      | ((name: string, args: Record<string, unknown>) => Promise<unknown>)
      | undefined,
    input: {} as Record<string, string>,
  },
}));

vi.mock('../../shared/use-mcp-view', () => ({
  useMcpView: () => ({
    toolCall: host.toolCall,
    callToolForResult: host.callToolForResult,
    inputText: (key: string) => host.input[key],
  }),
}));

afterEach(() => {
  cleanup();
  host.callToolForResult = undefined;
  host.input = {};
});

function ready(data: Record<string, unknown>) {
  host.toolCall = {
    status: 'ready',
    data: { sql: 'select 1', truncated: false, ...data },
  };
}

const run = (rows: Record<string, unknown>[]) => ({
  content: [{ type: 'text', text: 'Opened the query view for the user.' }],
  _meta: {
    [VIEW_DATA_META_KEY]: { rows, truncated: false, ran_at: 0, duration_ms: 5 },
  },
});

describe('ShowQuery', () => {
  it('shows a column per key and a row per result, with NULL for nulls', () => {
    ready({
      title: 'Newest users',
      rows: [
        { id: 1, email: 'a@example.com' },
        { id: 2, email: null },
      ],
      duration_ms: 12,
    });
    render(<ShowQuery />);

    expect(screen.getByRole('heading', { name: 'Newest users' })).toBeDefined();
    const table = screen.getByRole('table');
    expect(
      within(table)
        .getAllByRole('columnheader')
        .map((header) => header.textContent)
    ).toEqual(['id', 'email']);
    expect(within(table).getAllByRole('row')).toHaveLength(3);
    expect(within(table).getByText('NULL')).toBeDefined();
    expect(screen.getByText('2 rows · 12 ms')).toBeDefined();
  });

  it('says so when the query returned no rows, with no table', () => {
    ready({ rows: [] });
    render(<ShowQuery />);

    expect(screen.getByText('No rows returned.')).toBeDefined();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('says the rest were dropped when the result was cut', () => {
    ready({ rows: [{ id: 1 }], truncated: true });
    render(<ShowQuery />);

    expect(screen.getByText(/Showing the first 1\./)).toBeDefined();
  });

  it('does not report no rows when the only rows were too large to send', () => {
    ready({ rows: [], truncated: true });
    render(<ShowQuery />);

    expect(screen.getByText(/first row is too large/)).toBeDefined();
    expect(screen.queryByText('No rows returned.')).toBeNull();
  });

  it('shows a tool error instead of an empty table', () => {
    host.toolCall = { status: 'error', message: 'relation "x" does not exist' };
    render(<ShowQuery />);

    expect(screen.getByText('relation "x" does not exist')).toBeDefined();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('is busy while the query runs', () => {
    host.toolCall = { status: 'loading' };
    render(<ShowQuery />);

    expect(screen.getByRole('region', { busy: true })).toBeDefined();
  });

  describe('the query', () => {
    it('is hidden until shown, then sits between the header and the results', () => {
      ready({ rows: [{ id: 1 }], sql: 'select id from users limit 1' });
      render(<ShowQuery />);
      expect(screen.queryByText('select id from users limit 1')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Show query' }));

      const sql = screen.getByText('select id from users limit 1');
      const heading = screen.getByRole('heading');
      const table = screen.getByRole('table');
      expect(
        heading.compareDocumentPosition(sql) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(
        sql.compareDocumentPosition(table) & Node.DOCUMENT_POSITION_FOLLOWING
      ).toBeTruthy();
      expect(
        screen
          .getByRole('button', { name: 'Hide query' })
          .getAttribute('aria-expanded')
      ).toBe('true');
    });

    it('numbers each line of a multi-line query', () => {
      ready({ rows: [{ id: 1 }], sql: 'select id\nfrom users\nlimit 1' });
      const { container } = render(<ShowQuery />);

      fireEvent.click(screen.getByRole('button', { name: 'Show query' }));

      expect(
        [...container.querySelectorAll('[data-slot="line"]')].map(
          (line) => line.textContent
        )
      ).toEqual(['select id', 'from users', 'limit 1']);
    });

    it('hides again when toggled off', () => {
      ready({ rows: [{ id: 1 }], sql: 'select id from users limit 1' });
      render(<ShowQuery />);

      fireEvent.click(screen.getByRole('button', { name: 'Show query' }));
      fireEvent.click(screen.getByRole('button', { name: 'Hide query' }));

      expect(screen.queryByText('select id from users limit 1')).toBeNull();
    });
  });

  describe('display options', () => {
    const open = () =>
      fireEvent.click(screen.getByRole('button', { name: 'Display options' }));

    it('offers table and chart, with the current one pressed', () => {
      ready({ rows: [{ id: 1 }] });
      render(<ShowQuery />);

      open();

      const group = screen.getByRole('group', { name: 'Show results as' });
      expect(
        within(group)
          .getByRole('button', { name: 'Table' })
          .getAttribute('aria-pressed')
      ).toBe('true');
      expect(
        within(group)
          .getByRole('button', { name: 'Chart' })
          .getAttribute('aria-pressed')
      ).toBe('false');
    });

    it('switches to the chart and stays open for its settings', () => {
      ready({ rows: [{ month: 'jan', total: 5 }] });
      render(<ShowQuery />);

      open();
      fireEvent.click(screen.getByRole('button', { name: 'Chart' }));

      expect(screen.queryByRole('table')).toBeNull();
      expect(
        screen.getByRole('group', { name: 'Show results as' })
      ).toBeDefined();
      expect(screen.getByLabelText('X axis')).toBeDefined();
    });

    it('offers chart controls only for a chart, with sensible defaults', () => {
      ready({
        rows: [
          { month: 'jan', total: '120.5', count: 3 },
          { month: 'feb', total: '98', count: 5 },
        ],
      });
      render(<ShowQuery />);

      open();
      expect(screen.queryByLabelText('X axis')).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: 'Chart' }));

      expect((screen.getByLabelText('X axis') as HTMLSelectElement).value).toBe(
        'month'
      );
      expect((screen.getByLabelText('Y axis') as HTMLSelectElement).value).toBe(
        'total'
      );
      const y = screen.getByLabelText('Y axis');
      expect(
        within(y)
          .getAllByRole('option')
          .map((option) => option.textContent)
      ).toEqual(['total', 'count']);
      expect(
        screen.getByRole('button', { name: 'Bar' }).getAttribute('aria-pressed')
      ).toBe('true');
    });

    it('changes the chart type and axes', () => {
      ready({
        rows: [
          { month: 'jan', total: 1, count: 3 },
          { month: 'feb', total: 2, count: 5 },
        ],
      });
      render(<ShowQuery />);

      open();
      fireEvent.click(screen.getByRole('button', { name: 'Chart' }));
      fireEvent.click(screen.getByRole('button', { name: 'Line' }));
      fireEvent.change(screen.getByLabelText('Y axis'), {
        target: { value: 'count' },
      });

      expect(
        screen.getByRole('img', { name: 'Line chart of count by month' })
      ).toBeDefined();
    });

    it('starts as a line for dates and keeps the type once the user picks one', () => {
      ready({
        rows: [
          { day: '2026-01-01', total: 1, count: 3 },
          { day: '2026-01-02', total: 2, count: 5 },
        ],
      });
      render(<ShowQuery />);

      open();
      fireEvent.click(screen.getByRole('button', { name: 'Chart' }));
      expect(
        screen.getByRole('img', { name: 'Line chart of total by day' })
      ).toBeDefined();

      fireEvent.click(screen.getByRole('button', { name: 'Bar' }));
      fireEvent.change(screen.getByLabelText('Y axis'), {
        target: { value: 'count' },
      });
      expect(
        screen.getByRole('img', { name: 'Bar chart of count by day' })
      ).toBeDefined();
    });

    it('spaces a line of dates by time, and bars of the same rows evenly', () => {
      const rows = [
        { day: '2026-01-01', total: 10 },
        { day: '2026-01-02', total: 40 },
        { day: '2026-01-31', total: 45 },
      ];
      const dotXs = (container: HTMLElement) =>
        [...container.querySelectorAll('[data-slot="dot"]')].map((dot) =>
          Number(dot.getAttribute('cx'))
        );
      ready({ rows });
      const { container } = render(<ShowQuery />);
      open();
      fireEvent.click(screen.getByRole('button', { name: 'Chart' }));

      const [a, b, c] = dotXs(container) as [number, number, number];
      expect((c - b) / (b - a)).toBeCloseTo(29);

      fireEvent.click(screen.getByRole('button', { name: 'Bar' }));
      const bars = [...container.querySelectorAll('[data-slot="bar"]')].map(
        (bar) => Number(bar.getAttribute('x'))
      ) as [number, number, number];
      expect(bars[2] - bars[1]).toBeCloseTo(bars[1] - bars[0]);
    });

    it('labels a timestamp axis with distinct days, and keeps the full time in the tooltip', () => {
      const rows = Array.from({ length: 30 }, (_, i) => ({
        day: `2024-03-${String(i + 1).padStart(2, '0')}T00:00:00+00:00`,
        total: i,
      }));
      const ticks = (container: HTMLElement) =>
        [...container.querySelectorAll('svg [data-slot="tick"]')]
          .map((tick) => tick.textContent ?? '')
          .filter((text) => text.startsWith('2024'));
      ready({ rows });
      const { container } = render(<ShowQuery />);
      open();
      fireEvent.click(screen.getByRole('button', { name: 'Chart' }));

      for (const type of ['Line', 'Bar']) {
        fireEvent.click(screen.getByRole('button', { name: type }));
        const shown = ticks(container);
        expect(shown.length).toBeGreaterThan(3);
        expect(new Set(shown).size).toBe(shown.length);
        expect(shown.every((text) => /^2024-03-\d{2}$/.test(text))).toBe(true);
      }

      const strip = container.querySelectorAll('[data-slot="hit"]')[0];
      fireEvent.pointerEnter(strip as Element);
      expect(
        container.querySelector('[data-slot="tooltip-label"]')?.textContent
      ).toBe('2024-03-01T00:00:00+00:00');
    });

    it('keeps the first and last ticks of an hourly axis inside the chart', () => {
      const rows = Array.from({ length: 30 }, (_, i) => ({
        at: new Date(Date.UTC(2024, 2, 1, i)).toISOString(),
        total: i,
      }));
      ready({ rows });
      const { container } = render(<ShowQuery />);
      open();
      fireEvent.click(screen.getByRole('button', { name: 'Chart' }));

      const ticks = [
        ...container.querySelectorAll('svg [data-slot="tick"]'),
      ].filter((tick) => tick.textContent?.startsWith('2024'));
      const first = ticks[0];
      expect(first?.textContent).toBe('2024-03-01 00:00');
      expect(first?.getAttribute('text-anchor')).toBe('start');
      expect(first?.getAttribute('x')).toBe('0');
    });

    it('reaches every point of a date that has several, peak included', () => {
      ready({
        rows: [
          { day: '2026-01-01', total: 10 },
          { day: '2026-01-02', total: 15 },
          { day: '2026-01-02', total: 50 },
          { day: '2026-01-02', total: 25 },
          { day: '2026-02-01', total: 20 },
        ],
      });
      const { container } = render(<ShowQuery />);
      open();
      fireEvent.click(screen.getByRole('button', { name: 'Chart' }));

      const shown = [...container.querySelectorAll('[data-slot="hit"]')].map(
        (hit) => {
          fireEvent.pointerEnter(hit);
          return container.querySelector('[data-slot="tooltip-value"]')
            ?.textContent;
        }
      );
      expect(shown).toEqual(['10', '15', '50', '25', '20']);
      for (const hit of container.querySelectorAll('[data-slot="hit"]')) {
        expect(Number(hit.getAttribute('width'))).toBeGreaterThan(0);
        expect(Number(hit.getAttribute('height'))).toBeGreaterThan(0);
      }
    });

    it('says how many rows with no date are left off the chart', () => {
      ready({
        rows: [
          { day: null, total: 500 },
          { day: '2026-01-01', total: 10 },
          { day: '2026-02-01', total: 20 },
        ],
      });
      render(<ShowQuery />);
      open();
      fireEvent.click(screen.getByRole('button', { name: 'Chart' }));

      expect(
        screen.getByText("1 row with no date isn't charted.")
      ).toBeDefined();
    });

    describe('tooltip', () => {
      function openChart() {
        ready({
          rows: [
            { month: 'jan', total: 0.0004 },
            { month: 'feb', total: 12400 },
          ],
        });
        const { container } = render(<ShowQuery />);
        open();
        fireEvent.click(screen.getByRole('button', { name: 'Chart' }));
        return [
          ...container.querySelectorAll('[data-slot="hit"]'),
        ] as SVGElement[];
      }

      it('shows the exact value of the hovered slot, and hides on leaving', () => {
        const hits = openChart();

        fireEvent.pointerEnter(hits[0]!);
        expect(screen.getByText('0.0004')).toBeDefined();
        fireEvent.pointerEnter(hits[1]!);
        expect(screen.getByText('12,400')).toBeDefined();

        fireEvent.pointerLeave(hits[1]!);
        expect(screen.queryByText('12,400')).toBeNull();
      });
    });

    it('says so when no column is numeric', () => {
      ready({ rows: [{ name: 'a' }, { name: 'b' }] });
      render(<ShowQuery />);

      open();
      fireEvent.click(screen.getByRole('button', { name: 'Chart' }));

      expect(screen.getByText('No numeric column to chart.')).toBeDefined();
      expect(
        (screen.getByLabelText('Y axis') as HTMLSelectElement).disabled
      ).toBe(true);
    });

    it('opens and closes with the same button', () => {
      ready({ rows: [{ id: 1 }] });
      render(<ShowQuery />);
      const toggle = screen.getByRole('button', { name: 'Display options' });

      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('true');
      expect(
        screen.getByRole('group', { name: 'Show results as' })
      ).toBeDefined();

      fireEvent.click(toggle);
      expect(toggle.getAttribute('aria-expanded')).toBe('false');
      expect(
        screen.queryByRole('group', { name: 'Show results as' })
      ).toBeNull();
    });

    it('is not offered when there are no rows to show', () => {
      ready({ rows: [] });
      render(<ShowQuery />);

      expect(
        screen.queryByRole('button', { name: 'Display options' })
      ).toBeNull();
    });
  });

  describe('Run', () => {
    it('runs the same query again and shows the new rows', async () => {
      ready({ rows: [{ id: 1 }], sql: 'select id from users' });
      host.input = { project_id: 'abcdefghijklmnopqrst' };
      host.callToolForResult = vi
        .fn()
        .mockResolvedValue(run([{ id: 1 }, { id: 2 }]));
      render(<ShowQuery />);

      fireEvent.click(screen.getByRole('button', { name: 'Run' }));

      await waitFor(() =>
        expect(screen.getByText('2 rows · 5 ms')).toBeDefined()
      );
      expect(host.callToolForResult).toHaveBeenCalledWith('app_run_query', {
        sql: 'select id from users',
        project_id: 'abcdefghijklmnopqrst',
      });
    });

    it('sends no project_id when the tool call had none (a scoped server)', async () => {
      ready({ rows: [], sql: 'select 1' });
      host.callToolForResult = vi.fn().mockResolvedValue(run([]));
      render(<ShowQuery />);

      fireEvent.click(screen.getByRole('button', { name: 'Run' }));

      await waitFor(() => expect(host.callToolForResult).toHaveBeenCalled());
      expect(host.callToolForResult).toHaveBeenCalledWith('app_run_query', {
        sql: 'select 1',
      });
    });

    it('keeps the old rows and locks Run while the query is in flight', async () => {
      ready({ rows: [{ id: 1 }] });
      let finish: (value: unknown) => void = () => {};
      host.callToolForResult = vi.fn(
        () => new Promise((resolve) => (finish = resolve))
      );
      render(<ShowQuery />);

      fireEvent.click(screen.getByRole('button', { name: 'Run' }));

      const button = screen.getByRole('button', { name: 'Run' });
      expect((button as HTMLButtonElement).disabled).toBe(true);
      expect(screen.getByRole('table')).toBeDefined();
      fireEvent.click(button);
      expect(host.callToolForResult).toHaveBeenCalledTimes(1);

      await act(async () => finish(run([{ id: 9 }])));
      expect((button as HTMLButtonElement).disabled).toBe(false);
    });

    it('shows why a run failed instead of the old rows', async () => {
      ready({ rows: [{ id: 1 }] });
      host.callToolForResult = vi
        .fn()
        .mockRejectedValue(new Error('permission denied'));
      render(<ShowQuery />);

      fireEvent.click(screen.getByRole('button', { name: 'Run' }));

      await waitFor(() =>
        expect(screen.getByText('permission denied')).toBeDefined()
      );
      expect(screen.queryByRole('table')).toBeNull();
    });

    it('lets the user try again after the first run failed', async () => {
      host.toolCall = { status: 'error', message: 'timeout' };
      host.input = { sql: 'select 1' };
      host.callToolForResult = vi.fn().mockResolvedValue(run([{ one: 1 }]));
      render(<ShowQuery />);

      fireEvent.click(screen.getByRole('button', { name: 'Run' }));

      await waitFor(() => expect(screen.getByRole('table')).toBeDefined());
    });

    it('is not offered when the host cannot call tools', () => {
      ready({ rows: [{ id: 1 }] });
      render(<ShowQuery />);

      expect(screen.queryByRole('button', { name: 'Run' })).toBeNull();
    });
  });
});
