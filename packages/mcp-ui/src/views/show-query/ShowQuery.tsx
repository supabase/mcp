import '../../shared/button.css';
import '../../shared/message.css';
import type { McpAppsTelemetry } from '@supabase/mcp-server-supabase/apps-telemetry';
import { type ReactNode, useId, useState } from 'react';
import {
  CodeSquareIcon,
  EyeIcon,
  EyeOffIcon,
  PlayIcon,
  SpinnerIcon,
} from '../../shared/icons';
import { Message } from '../../shared/Message';
import { readViewData } from '../../shared/tool-result';
import { useMcpView } from '../../shared/use-mcp-view';
import { Chart } from './Chart';
import { defaultChartType, resolveAxes } from './chart-columns';
import {
  type ChartSettings,
  type Display,
  DisplayOptionsPanel,
  DisplayOptionsToggle,
} from './DisplayOptions';
import { formatDuration } from './format-cell';
import { runQuery } from './query-client';
import { type ParsedRunResult, parseViewData } from './query-schema';
import { ResultsTable } from './ResultsTable';

const DEFAULT_TITLE = 'Query results';
const CANCELLED_MESSAGE = 'The request was cancelled.';

/** The SQL's lines, each shown with its number. */
const linesOf = (sql: string) => sql.split(/\r?\n/);

const plural = (count: number, noun: string) =>
  `${count} ${count === 1 ? noun : `${noun}s`}`;

type QueryData = ReturnType<typeof parseViewData>;

/** Where the user's own runs are: running, or what the last one gave. */
type Rerun =
  | { status: 'running'; previous?: ParsedRunResult }
  | { status: 'done'; result: ParsedRunResult }
  | { status: 'error'; message: string };

/** What the body shows: the run's rows, or why there are none. */
type Shown =
  | { status: 'loading' }
  | { status: 'done'; result: ParsedRunResult }
  | { status: 'error'; message: string };

/**
 * View for the `show_query` tool: the rows a SQL query returned, in a table.
 * The query is one click away, and Run reads it again through `app_run_query`,
 * which only reads. The user changes the query by asking the assistant.
 */
export function ShowQuery() {
  const { toolCall, callToolForResult, inputText } = useMcpView<QueryData>(
    'supabase-show-query',
    {
      view: 'query' satisfies McpAppsTelemetry.View,
      read: (result) => parseViewData(readViewData(result)),
    }
  );
  const sqlId = useId();
  const optionsId = useId();
  const titleId = useId();
  const [isQueryShown, setIsQueryShown] = useState(false);
  const [isOptionsShown, setIsOptionsShown] = useState(false);
  const [display, setDisplay] = useState<Display>('table');
  const [chartPick, setChartPick] = useState<Partial<ChartSettings>>({});
  const [rerun, setRerun] = useState<Rerun>();

  const data = toolCall.status === 'ready' ? toolCall.data : undefined;
  const title = data?.title ?? inputText('title') ?? DEFAULT_TITLE;
  // Known from the tool's input even when the first run failed, so Run can
  // try again.
  const sql = data?.sql || inputText('sql');
  // A project-scoped server drops `project_id` from tool inputs, and rejects
  // it if sent, so the view passes it on only when the call had one.
  const projectId = inputText('project_id');
  const isRunning = rerun?.status === 'running';

  const shown = shownRun(toolCall, data, rerun);
  const rows = shown.status === 'done' ? shown.result.rows : undefined;
  const hasRows = rows !== undefined && rows.length > 0;
  const axes = resolveAxes(rows ?? [], chartPick);
  // The type follows the X column until the user picks one.
  const chart: ChartSettings = {
    type: chartPick.type ?? defaultChartType(rows ?? [], axes.x),
    x: axes.x,
    y: axes.y,
  };

  function handleChartChange(next: ChartSettings) {
    setChartPick((prev) => ({
      ...next,
      type: next.type === chart.type ? prev.type : next.type,
    }));
  }

  async function handleRun() {
    if (!callToolForResult || !sql || isRunning) return;
    setRerun({
      status: 'running',
      previous: shown.status === 'done' ? shown.result : undefined,
    });
    try {
      const result = await runQuery(callToolForResult, { sql, projectId });
      setRerun({ status: 'done', result });
    } catch (error) {
      setRerun({
        status: 'error',
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return (
    <section
      className="show-query"
      aria-labelledby={titleId}
      aria-busy={shown.status === 'loading' || isRunning}
    >
      <div data-slot="content">
        <header data-slot="header">
          <CodeSquareIcon slot="header-icon" />
          <h2 data-slot="title" id={titleId}>
            {title}
          </h2>
          <div data-slot="actions">
            {hasRows && (
              <DisplayOptionsToggle
                isOpen={isOptionsShown}
                controlsId={optionsId}
                onToggle={() => setIsOptionsShown(!isOptionsShown)}
              />
            )}
            {sql && (
              <button
                type="button"
                className="ghost"
                data-size="sm"
                data-slot="toggle-query"
                aria-expanded={isQueryShown}
                aria-controls={sqlId}
                aria-label={isQueryShown ? 'Hide query' : 'Show query'}
                title={isQueryShown ? 'Hide query' : 'Show query'}
                onClick={() => setIsQueryShown(!isQueryShown)}
              >
                {isQueryShown ? <EyeOffIcon /> : <EyeIcon />}
              </button>
            )}
            {callToolForResult && sql && (
              <button
                type="button"
                data-size="sm"
                data-slot="run"
                disabled={isRunning}
                onClick={() => void handleRun()}
              >
                {isRunning ? <SpinnerIcon /> : <PlayIcon />}
                Run
              </button>
            )}
          </div>
        </header>
        <div data-slot="workspace">
          <div data-slot="main">
            {isQueryShown && sql && (
              <div data-slot="sql" id={sqlId}>
                <pre data-slot="code">
                  <code>
                    {linesOf(sql).map((line, index) => (
                      // Lines have no identity of their own, and never reorder.
                      // The browser numbers them (see view.css).
                      <span key={index} data-slot="line">
                        {line}
                      </span>
                    ))}
                  </code>
                </pre>
              </div>
            )}
            <Body shown={shown} label={title} display={display} chart={chart} />
          </div>
          {isOptionsShown && hasRows && (
            <DisplayOptionsPanel
              id={optionsId}
              value={display}
              onChange={setDisplay}
              chart={chart}
              columns={axes.columns}
              numericColumns={axes.numericColumns}
              onChartChange={handleChartChange}
            />
          )}
        </div>
      </div>
    </section>
  );
}

/**
 * What to show: the user's latest run if there is one (the previous result
 * stays up while a run is in flight), else the run the view opened with.
 */
function shownRun(
  toolCall: ReturnType<typeof useMcpView<QueryData>>['toolCall'],
  data: QueryData | undefined,
  rerun: Rerun | undefined
): Shown {
  if (rerun?.status === 'done') return rerun;
  if (rerun?.status === 'error') return rerun;
  if (rerun?.status === 'running' && rerun.previous) {
    return { status: 'done', result: rerun.previous };
  }
  if (toolCall.status === 'ready' && data) {
    return { status: 'done', result: data };
  }
  if (toolCall.status === 'cancelled') {
    return { status: 'error', message: toolCall.reason ?? CANCELLED_MESSAGE };
  }
  if (toolCall.status === 'error') {
    return { status: 'error', message: toolCall.message };
  }
  return { status: 'loading' };
}

function Body({
  shown,
  label,
  display,
  chart,
}: {
  shown: Shown;
  label: string;
  display: Display;
  chart: ChartSettings;
}): ReactNode {
  if (shown.status === 'loading') return <Loading />;
  if (shown.status === 'error') {
    return <Status tone="error">{shown.message}</Status>;
  }

  const { rows, truncated, duration_ms } = shown.result;
  return (
    <>
      {rows.length === 0 && (
        <Status>
          {truncated
            ? 'The first row is too large to show. Select fewer columns.'
            : 'No rows returned.'}
        </Status>
      )}
      {rows.length > 0 && display === 'chart' && !(chart.x && chart.y) && (
        <Status>No numeric column to chart.</Status>
      )}
      {rows.length > 0 && display === 'chart' && chart.x && chart.y && (
        <Chart rows={rows} type={chart.type} x={chart.x} y={chart.y} />
      )}
      {rows.length > 0 && display === 'table' && (
        <ResultsTable rows={rows} label={label} />
      )}
      <footer data-slot="footer">
        <span data-slot="summary">
          {[
            plural(rows.length, 'row'),
            duration_ms === undefined ? undefined : formatDuration(duration_ms),
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
        {truncated && rows.length > 0 && (
          <span data-slot="notice">
            Showing the first {rows.length}. Ask the assistant to narrow the
            query.
          </span>
        )}
      </footer>
    </>
  );
}

/** A line of status text, lined up with the header. */
function Status({
  children,
  tone,
}: {
  children: ReactNode;
  tone?: 'error';
}) {
  return (
    <div data-slot="status">
      <Message tone={tone}>{children}</Message>
    </div>
  );
}

/** Rows' shape while the query runs. */
function Loading() {
  return (
    <div data-slot="loading">
      <span className="sr-only">Running query</span>
      {[0, 1, 2].map((row) => (
        <span key={row} data-slot="skeleton" aria-hidden="true" />
      ))}
    </div>
  );
}
