import '../../shared/button.css';
import type { McpAppsTelemetry } from '@supabase/mcp-server-supabase/apps-telemetry';
import {
  type CSSProperties,
  type ReactNode,
  type Ref,
  type RefObject,
  useRef,
} from 'react';
import { useAnnouncement } from '../../shared/Announcer';
import { ExpandIcon, RefreshIcon, SpinnerIcon } from '../../shared/icons';
import { readViewData } from '../../shared/tool-result';
import type { DisplayMode, Layout } from '../../shared/use-display-mode';
import { useMcpView } from '../../shared/use-mcp-view';
import { CategoryFilter } from './CategoryFilter';
import { HANDED_MESSAGE } from './handoff';
import { IssuesList } from './IssuesList';
import type { IssueCheck } from './issues-schema';
import { checkNotice, fitHeading, plural } from './labels';
import type { ListModel, PartialList } from './list-model';
import { LoadMore } from './LoadMore';
import { Pager } from './Pager';
import { refreshTool } from './refresh-tool';
import { SelectionBar } from './SelectionBar';
import { type IssuesEvents, issuesEvents } from './telemetry';
import { type ActiveIssuesView, useIssues } from './use-issues';
import { usePaneFocus } from './use-pane-focus';

const TITLE_ID = 'show-issues-title';

/** Shown by a view that a newer one of the same project has retired. */
export const RETIRED_NOTICE =
  'A newer issues view is open elsewhere in this chat.';

/**
 * View for the `show_issues` tool: a project's issues, to select and hand to
 * the assistant with "Review selected (N)". Laid out by its container (see
 * `view.display`): fit, five to a page with a pager, where the view sets its
 * own height; fill, one scrolling list that "Load more" appends to, where the
 * host fixes the height or, in fullscreen, caps it.
 */
export function ShowIssues() {
  const view = useMcpView<unknown, IssuesEvents>('supabase-show-issues', {
    view: 'issues' satisfies McpAppsTelemetry.View,
    events: issuesEvents,
    read: readViewData,
    // Read after each render, so `refresh_issues_view` acts on the issues
    // view as `useIssues` returns it below.
    tools: () => [refreshTool(issues)],
  });
  const { display } = view;
  // The list pane (fill layout), which shows a list that starts over (another
  // filter, or a refresh as it starts) from the top.
  const pane = useRef<HTMLDivElement>(null);
  const issues = useIssues(view, {
    onRestart: () => {
      if (pane.current) pane.current.scrollTop = 0;
    },
  });
  return issues.status === 'retired' ? (
    <RetiredIssues
      layout={display.layout}
      cappedHeight={display.cappedHeight}
    />
  ) : (
    <ActiveIssues issues={issues} display={display} pane={pane} />
  );
}

/**
 * The labelled section and its header, which both states share. In fill
 * layout the section fills the viewport, inside the host's safe area, or is
 * as tall as the host's cap.
 */
function IssuesScaffold({
  layout = 'fit',
  cappedHeight,
  heading = 'Issues',
  headerEnd,
  children,
}: {
  layout?: Layout;
  /** The height to take in fill, when the host caps it (see `DisplayMode`). */
  cappedHeight?: number;
  heading?: string;
  /** Follows the title in the header. */
  headerEnd?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      className="show-issues"
      data-layout={layout === 'fill' ? layout : undefined}
      data-capped={cappedHeight !== undefined}
      style={
        cappedHeight === undefined
          ? undefined
          : ({
              '--sb-view-show-issues-capped-height': `${cappedHeight}px`,
            } as CSSProperties)
      }
      aria-labelledby={TITLE_ID}
    >
      {/* The parts' box: it carries the view's width flags, which the
          section, as the width's container, cannot see itself. */}
      <div data-slot="content">
        <header data-slot="header">
          <h2 data-slot="title" id={TITLE_ID}>
            {heading}
          </h2>
          {headerEnd}
        </header>
        {children}
      </div>
    </section>
  );
}

/** A retired view: the heading and a notice that points to the newer view. */
function RetiredIssues({
  layout,
  cappedHeight,
}: Pick<DisplayMode, 'layout' | 'cappedHeight'>) {
  useAnnouncement(RETIRED_NOTICE);
  return (
    <IssuesScaffold layout={layout} cappedHeight={cappedHeight}>
      <ul data-slot="notices">
        <li data-slot="notice">{RETIRED_NOTICE}</li>
      </ul>
    </IssuesScaffold>
  );
}

function ActiveIssues({
  issues,
  display,
  pane,
}: {
  issues: ActiveIssuesView;
  display: DisplayMode;
  /** The list pane, in fill layout. */
  pane: RefObject<HTMLDivElement | null>;
}) {
  const { list, selecting, server } = issues;
  const focus = usePaneFocus({ pane, content: list.content });

  useAnnouncement(list.announce);
  useAnnouncement(list.alert, 'assertive');
  const handoff =
    selecting?.review.kind === 'message' ? selecting.review.handoff : undefined;
  useAnnouncement(handoff?.status === 'handed' ? HANDED_MESSAGE : undefined);
  useAnnouncement(
    handoff?.status === 'failed' ? handoff.message : undefined,
    'assertive'
  );

  const issuesList = (
    <IssuesList
      content={list.content}
      reserve={list.reserve}
      selection={
        selecting && {
          isSelected: (key) => selecting.selection.has(key),
          onToggle: selecting.toggle,
          disabled: handoff?.status === 'sending',
        }
      }
    />
  );

  const fill = display.layout === 'fill';
  return (
    <IssuesScaffold
      layout={display.layout}
      cappedHeight={display.cappedHeight}
      // In fill, the pressed filter button names the type shown.
      heading={fill ? undefined : fitHeading(issues.type)}
      headerEnd={
        <>
          {display.canExpand && <ExpandButton onExpand={display.expand} />}
          {server.kind === 'tools' && (
            <RefreshButton
              ref={focus.refresh}
              refreshing={list.refreshing}
              disabled={!list.canRefresh}
              onRefresh={server.refresh}
            />
          )}
        </>
      }
    >
      {fill ? (
        <FillBody
          issues={issues}
          rows={issuesList}
          pane={pane}
          appendPage={focus.appendPage}
        />
      ) : (
        <FitBody notices={list.notices} rows={issuesList} />
      )}

      {(list.pager || selecting) && (
        <footer data-slot="footer">
          {list.pager && (
            <Pager
              label={list.range}
              {...list.pager}
              onPrevious={issues.previous}
              onNext={issues.next}
            />
          )}
          {selecting && (
            <SelectionBar
              count={selecting.selection.size}
              action={selecting.review}
              loading={list.loadingAll}
              onClear={selecting.clear}
            />
          )}
        </footer>
      )}
    </IssuesScaffold>
  );
}

/**
 * Fill layout's body: the filter, then `main`: the list pane, which scrolls
 * on its own.
 */
function FillBody({
  issues,
  rows,
  pane,
  appendPage,
}: {
  issues: ActiveIssuesView;
  /** The list of rows. */
  rows: ReactNode;
  pane: Ref<HTMLDivElement>;
  /** Loads the next page with `load`, keeping focus (see `usePaneFocus`). */
  appendPage: (load: () => Promise<boolean>) => Promise<void>;
}) {
  const { list } = issues;
  return (
    <>
      {issues.filter && <CategoryFilter {...issues.filter} />}
      <div data-slot="main">
        <div data-slot="list-pane" ref={pane}>
          <Notices {...list.notices} />
          {rows}
          {list.loadMore && (
            <LoadMore
              state={list.loadMore}
              onLoadMore={() => void appendPage(issues.loadMore)}
              onRetry={() => void appendPage(issues.retryMore)}
            />
          )}
        </div>
      </div>
    </>
  );
}

/** Fit layout's body: the notices, then the page of rows. */
function FitBody({
  notices,
  rows,
}: {
  notices: ListModel['notices'];
  rows: ReactNode;
}) {
  return (
    <>
      <Notices {...notices} />
      {rows}
    </>
  );
}

/**
 * Reloads from the first page, and the way out of a failed load. Icon-only,
 * named "Refresh"; a disabled spinner while it reloads, and disabled while
 * the first page loads.
 */
function RefreshButton({
  ref,
  refreshing,
  disabled,
  onRefresh,
}: {
  ref?: Ref<HTMLButtonElement>;
  refreshing: boolean;
  disabled: boolean;
  onRefresh: () => void;
}) {
  return (
    <button
      ref={ref}
      type="button"
      data-size="sm"
      data-slot="refresh"
      aria-label="Refresh"
      title="Refresh"
      disabled={disabled}
      onClick={onRefresh}
    >
      {refreshing ? <SpinnerIcon /> : <RefreshIcon />}
    </button>
  );
}

/**
 * Asks the host to show the view in fullscreen. Icon-only, named "Expand";
 * shown only while the view is inline and the host offers fullscreen.
 */
function ExpandButton({ onExpand }: { onExpand: () => void }) {
  return (
    <button
      type="button"
      data-size="sm"
      data-slot="expand"
      aria-label="Expand"
      onClick={onExpand}
    >
      <ExpandIcon />
    </button>
  );
}

/** Checks that couldn't be read, rows that couldn't be shown, and a partial list. */
function Notices({
  unreadChecks,
  dropped,
  partial,
}: {
  unreadChecks: IssueCheck[];
  dropped: number;
  partial?: PartialList;
}) {
  if (unreadChecks.length === 0 && dropped === 0 && !partial) return null;
  return (
    <ul data-slot="notices">
      {unreadChecks.map((check) => (
        <li key={check.type} data-slot="notice" data-tone="warning">
          {checkNotice(check)}
        </li>
      ))}
      {dropped > 0 && (
        <li data-slot="notice" data-tone="warning">
          {plural(dropped, 'issue')} could not be shown.
        </li>
      )}
      {partial && <PartialNotice {...partial} />}
    </ul>
  );
}

/** "Showing 10 of 23. Ask the assistant for the rest." */
function PartialNotice({ shown, total }: PartialList) {
  const showing =
    total === undefined
      ? `Showing the first ${plural(shown, 'issue')}.`
      : `Showing ${shown} of ${total}.`;
  return <li data-slot="notice">{showing} Ask the assistant for the rest.</li>;
}
