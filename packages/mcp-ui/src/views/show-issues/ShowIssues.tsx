import '../../shared/button.css';
import type { McpAppsTelemetry } from '@supabase/mcp-server-supabase/apps-telemetry';
import { type ReactNode, type RefObject, useRef } from 'react';
import { flushSync } from 'react-dom';
import { useAnnouncement } from '../../shared/Announcer';
import {
  ChevronLeftIcon,
  ExpandIcon,
  RefreshIcon,
  SpinnerIcon,
} from '../../shared/icons';
import { readViewData } from '../../shared/tool-result';
import {
  type DisplayMode,
  type Layout,
  useDisplayMode,
} from '../../shared/use-display-mode';
import { useMcpView } from '../../shared/use-mcp-view';
import { CategoryFilter, TYPE_NAMES } from './CategoryFilter';
import { HANDED_MESSAGE } from './handoff';
import { IssueDetail } from './IssueDetail';
import { IssuesList } from './IssuesList';
import { type IssueCheck, type IssueType, issueKey } from './issues-schema';
import type { PartialList } from './list-model';
import { LoadMore } from './LoadMore';
import { Pager } from './Pager';
import { refreshTool } from './refresh-tool';
import { SelectionBar } from './SelectionBar';
import { type IssuesEvents, issuesEvents } from './telemetry';
import { type ActiveIssuesView, useIssues } from './use-issues';

const TITLE_ID = 'show-issues-title';

/** Shown by a view that a newer one of the same project has retired. */
export const RETIRED_NOTICE =
  'A newer issues view is open elsewhere in this chat.';

/** "Health checks could not be read: …", for a category the server couldn't read. */
export function checkNotice(check: IssueCheck) {
  const text = `${TYPE_NAMES[check.type]} checks could not be read`;
  return check.reason ? `${text}: ${check.reason}` : `${text}.`;
}

/** Fit layout's heading, which names the type it shows ("Security issues"). */
const fitHeading = (type: IssueType) =>
  type === 'all' ? 'Issues' : `${TYPE_NAMES[type]} issues`;

const plural = (count: number, noun: string) =>
  `${count} ${count === 1 ? noun : `${noun}s`}`;

/**
 * View for the `show_issues` tool: a project's issues, to select and hand to
 * the assistant with "Review selected (N)". Laid out by its container (see
 * `useDisplayMode`): fit, five to a page with a pager, where the view sets its
 * own height; fill, one scrolling list that "Load more" appends to, where the
 * host fixes the height.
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
  const display = useDisplayMode(view);
  // The list pane (fill layout), which shows a list that starts over (another
  // filter, or a refresh as it starts) from the top.
  const pane = useRef<HTMLDivElement>(null);
  const issues = useIssues(view, {
    onRestart: () => {
      if (pane.current) pane.current.scrollTop = 0;
    },
  });
  return issues.status === 'retired' ? (
    <RetiredIssues layout={display.layout} />
  ) : (
    <ActiveIssues
      issues={issues}
      display={display}
      pane={pane}
      openLink={view.openLink}
    />
  );
}

/**
 * The labelled section and its header, which both states share. In fill
 * layout the section fills the viewport, inside the host's safe area.
 */
function IssuesScaffold({
  layout = 'fit',
  heading = 'Issues',
  detailOpen,
  headerStart,
  headerEnd,
  children,
}: {
  layout?: Layout;
  heading?: string;
  /** An issue's detail is open (fill layout). */
  detailOpen?: boolean;
  /** Comes before the title in the header. */
  headerStart?: ReactNode;
  /** Follows the title in the header. */
  headerEnd?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      className="show-issues"
      data-layout={layout === 'fill' ? layout : undefined}
      aria-labelledby={TITLE_ID}
    >
      {/* The parts' box: it carries the view's width flags, which the
          section, as the width's container, cannot see itself. */}
      <div data-slot="content" data-detail={detailOpen ? 'open' : undefined}>
        <header data-slot="header">
          {headerStart}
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
function RetiredIssues({ layout }: { layout: Layout }) {
  useAnnouncement(RETIRED_NOTICE);
  return (
    <IssuesScaffold layout={layout}>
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
  openLink,
}: {
  issues: ActiveIssuesView;
  display: DisplayMode;
  /** The list pane, in fill layout. */
  pane: RefObject<HTMLDivElement | null>;
  openLink?: (url: string) => void;
}) {
  const { list, selecting, server, detail } = issues;
  const shown = detail?.shown;
  const detailHeading = useRef<HTMLHeadingElement>(null);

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
      details={
        detail && {
          current: shown && issueKey(shown.issue),
          onOpen: (issue) => {
            // Already open: only focus moves there again. The heading of
            // another issue is drawn only once its opening has rendered,
            // hence `flushSync`.
            if (!shown || issueKey(shown.issue) !== issueKey(issue)) {
              flushSync(() => detail.show(issue));
            }
            detailHeading.current?.focus();
          },
        }
      }
    />
  );

  /**
   * The user closes the detail: focus goes back to the details button of the
   * row that opened it, or the first row's when the issue has left the list
   * (another filter). A narrow view hides the list under the detail until the
   * close has rendered, hence `flushSync`.
   */
  const closeDetail = () => {
    if (!detail || !shown) return;
    const key = issueKey(shown.issue);
    flushSync(detail.close);
    const buttons = [
      ...(pane.current?.querySelectorAll<HTMLElement>(
        '.issue-row [data-slot="details"]'
      ) ?? []),
    ];
    (
      buttons.find((button) => button.dataset.issue === key) ?? buttons[0]
    )?.focus();
  };

  /**
   * Asks for the next page with `load` (Load more, or Retry), and keeps
   * keyboard focus that the answer takes Load more away from: at the end of
   * the list, it moves to the first row the answer appended; when the server
   * rejected the cursor, to Refresh, the way on. Rows without a checkbox have
   * nothing to focus, so Refresh then too.
   */
  const appendPage = async (load: () => Promise<boolean>) => {
    const from =
      list.content.status === 'ready' ? list.content.items.length : 0;
    const hadFocus = !!pane.current
      ?.querySelector('.load-more')
      ?.contains(document.activeElement);
    if (!(await load()) || !hadFocus) return;
    const root = pane.current;
    // The view has left fill layout, or the host has focus.
    if (!root || !document.hasFocus()) return;
    // Focus is still on Load more, or where the user put it.
    const focused = document.activeElement;
    if (focused && focused !== document.body) return;
    const end = root.querySelector('.load-more');
    if (end?.querySelector('[data-slot="action"]')) return;
    const row = root.querySelectorAll('.issue-row')[from];
    const target =
      (end ? undefined : row?.querySelector('input')) ??
      root.closest('section')?.querySelector('[data-slot="refresh"]');
    if (target instanceof HTMLElement) target.focus();
  };

  return (
    <IssuesScaffold
      layout={display.layout}
      // In fill, the pressed filter button names the type shown.
      heading={display.layout === 'fit' ? fitHeading(issues.type) : undefined}
      detailOpen={!!shown}
      headerStart={shown && <BackButton onBack={closeDetail} />}
      headerEnd={
        <>
          {display.canExpand && <ExpandButton onExpand={display.expand} />}
          {server.kind === 'tools' && (
            <RefreshButton
              refreshing={list.refreshing}
              disabled={!list.canRefresh}
              onRefresh={server.refresh}
            />
          )}
        </>
      }
    >
      {display.layout === 'fill' ? (
        // The filter, then `main`: the list pane, and an issue's detail
        // beside it in a wide view or over it in a narrow one. Each pane
        // scrolls on its own. The list pane stays while the detail is open,
        // so it keeps its rows and its scroll position.
        <>
          {issues.filter && <CategoryFilter {...issues.filter} />}
          <div data-slot="main">
            <div data-slot="list-pane" ref={pane}>
              <Notices {...list.notices} />
              {issuesList}
              {list.loadMore && (
                <LoadMore
                  state={list.loadMore}
                  onLoadMore={() => void appendPage(issues.loadMore)}
                  onRetry={() => void appendPage(issues.retryMore)}
                />
              )}
            </div>
            {detail && shown && (
              <div data-slot="detail-pane">
                <IssueDetail
                  issue={shown.issue}
                  load={shown.load}
                  headingRef={detailHeading}
                  selection={
                    selecting && {
                      selected: selecting.selection.has(issueKey(shown.issue)),
                      disabled: handoff?.status === 'sending',
                      onToggle: () => selecting.toggle(shown.issue),
                    }
                  }
                  review={
                    detail.review && selecting?.review.kind === 'message'
                      ? {
                          handoff: selecting.review.handoff,
                          onReview: () => detail.review?.(shown.issue),
                        }
                      : undefined
                  }
                  openLink={openLink}
                  onRetry={detail.retry}
                  onClose={closeDetail}
                />
              </div>
            )}
          </div>
        </>
      ) : (
        <>
          <Notices {...list.notices} />
          {issuesList}
        </>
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
 * Reloads from the first page, and the way out of a failed load. Icon-only,
 * named "Refresh"; a disabled spinner while it reloads, and disabled while
 * the first page loads.
 */
function RefreshButton({
  refreshing,
  disabled,
  onRefresh,
}: {
  refreshing: boolean;
  disabled: boolean;
  onRefresh: () => void;
}) {
  return (
    <button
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
 * Back to the list from an issue's detail, before the title. Icon-only,
 * named "Back to issues". Only a narrow view shows it, where the detail
 * takes the list's place; a wide view shows both, and the detail's own
 * Close (see `view.css`). Not bound to Escape or the browser's back: the
 * host owns both.
 */
function BackButton({ onBack }: { onBack: () => void }) {
  return (
    <button
      type="button"
      data-size="sm"
      data-slot="back"
      aria-label="Back to issues"
      onClick={onBack}
    >
      <ChevronLeftIcon />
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
