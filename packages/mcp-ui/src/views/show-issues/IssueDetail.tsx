import '../../shared/button.css';
import { type MouseEvent, type Ref, useId, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { CopyField } from '../../shared/CopyField';
import {
  CheckIcon,
  ExternalLinkIcon,
  SpinnerIcon,
  XCircleIcon,
} from '../../shared/icons';
import { Message } from '../../shared/Message';
import { HANDED_MESSAGE, type Handoff } from './handoff';
import type { DetailLoad } from './issue-detail';
import { issueMeta } from './IssueRow';
import {
  type AffectedObject,
  type IssueSummary,
  issueKey,
  type ParsedIssue,
} from './issues-schema';
import { SeverityIndicator } from './SeverityIndicator';

/** Affected objects shown before "Show more". */
export const AFFECTED_SHOWN = 10;

/**
 * One issue in full, in a pane beside the list or in its place (fill layout;
 * see `view.css`): its title, severity and category from the row, then, once
 * read, its description, the objects it affects and its docs link, and the
 * actions on it. Never a modal or popover: hosts clip them. The affected
 * objects are drawn here only; nothing in this pane is shared with the model
 * or tracked.
 */
export function IssueDetail({
  issue,
  load,
  headingRef,
  selection,
  review,
  openLink,
  onRetry,
  onClose,
}: {
  /** The issue, as its row has it. */
  issue: IssueSummary;
  load: DetailLoad;
  /** The heading, which takes focus when the detail opens. */
  headingRef: Ref<HTMLHeadingElement>;
  /** Adding to and removing from the selection, where issues can be selected. */
  selection?: { selected: boolean; disabled: boolean; onToggle: () => void };
  /** "Review this issue", on a host that takes messages from the view. */
  review?: { handoff: Handoff; onReview: () => void };
  /** Opens a link through the host; absent where the host can't. */
  openLink?: (url: string) => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  const id = useId();
  return (
    <section
      className="issue-detail"
      aria-labelledby={`${id}-title`}
      aria-busy={load.status === 'loading' || undefined}
    >
      <header data-slot="title-row">
        <h3 data-slot="title" id={`${id}-title`} tabIndex={-1} ref={headingRef}>
          {issue.title}
        </h3>
        {/* A wide view's way back; a narrow one has Back in the view's
            header instead (see `view.css`). */}
        <button
          type="button"
          data-size="sm"
          data-slot="close"
          className="ghost"
          aria-label="Close details"
          onClick={onClose}
        >
          Close
        </button>
      </header>
      <p data-slot="meta">
        <SeverityIndicator severity={issue.severity} />
        {issueMeta(issue)}
      </p>

      {load.status === 'loading' && <LoadingBody />}
      {load.status === 'failed' && (
        <div data-slot="failure">
          <Message tone="error">{load.message}</Message>
          {load.retry && (
            <button type="button" data-size="sm" onClick={onRetry}>
              Retry
            </button>
          )}
        </div>
      )}
      {load.status === 'loaded' && (
        // Keyed, so another issue starts with its objects folded again.
        <LoadedBody
          key={issueKey(issue)}
          issue={load.issue}
          openLink={openLink}
        />
      )}

      {(selection || review) && (
        <DetailActions issue={issue} selection={selection} review={review} />
      )}
    </section>
  );
}

/** The description's lines and a few objects' worth of placeholder. */
function LoadingBody() {
  return (
    <div data-slot="skeleton-body" aria-hidden="true">
      <span data-slot="skeleton" data-width="long" />
      <span data-slot="skeleton" data-width="long" />
      <span data-slot="skeleton" data-width="short" />
      <span data-slot="skeleton" data-width="block" />
      <span data-slot="skeleton" data-width="block" />
    </div>
  );
}

/** The issue as read: description, affected objects and docs link. */
function LoadedBody({
  issue,
  openLink,
}: {
  issue: ParsedIssue;
  openLink?: (url: string) => void;
}) {
  const docsUrl = safeUrl(issue.docs_url);
  return (
    <>
      {issue.description && <p data-slot="description">{issue.description}</p>}
      {issue.affected.length > 0 && (
        <AffectedObjects
          objects={issue.affected}
          total={issue.affected_count}
        />
      )}
      {docsUrl &&
        (openLink ? (
          <a
            data-slot="docs-link"
            href={docsUrl}
            onClick={(event: MouseEvent<HTMLAnchorElement>) => {
              // Sandboxed views can't navigate: the host opens the link.
              // `href` keeps it a real link for assistive tech and copying.
              event.preventDefault();
              openLink(docsUrl);
            }}
          >
            Read the docs
            <ExternalLinkIcon size={12} />
          </a>
        ) : (
          <CopyField label="Docs link" value={docsUrl} />
        ))}
    </>
  );
}

/** An `https:` link, or none: a link the host opens must be a web page. */
function safeUrl(url: string | undefined) {
  if (!url) return undefined;
  try {
    return new URL(url).protocol === 'https:' ? url : undefined;
  } catch {
    return undefined;
  }
}

/** `schema.name`, or the name alone for an object outside a schema. */
export const objectName = ({ resource }: AffectedObject) =>
  resource.schema ? `${resource.schema}.${resource.name}` : resource.name;

/**
 * The first `AFFECTED_SHOWN` objects, and "Show N more" to unfold the rest
 * the server sent in place. Once all are shown, "and N more" counts those
 * the server left out. Long names wrap.
 */
function AffectedObjects({
  objects,
  total,
}: {
  objects: AffectedObject[];
  total?: number;
}) {
  const id = useId();
  const [unfolded, setUnfolded] = useState(false);
  const folded = !unfolded && objects.length > AFFECTED_SHOWN;
  const shown = folded ? objects.slice(0, AFFECTED_SHOWN) : objects;
  const hidden = objects.length - shown.length;
  const unsent = total === undefined ? 0 : total - objects.length;

  const firstUnfolded = useRef<HTMLLIElement>(null);
  // "Show more" goes away once pressed: focus moves to the first object it
  // unfolded, so it isn't lost. That object is only drawn once the unfolding
  // has rendered, hence `flushSync`.
  const unfold = () => {
    flushSync(() => setUnfolded(true));
    firstUnfolded.current?.focus();
  };

  return (
    <section data-slot="affected" aria-labelledby={`${id}-heading`}>
      <h4 data-slot="affected-heading" id={`${id}-heading`}>
        Affected objects
      </h4>
      <ul data-slot="objects">
        {shown.map((object, index) => (
          <li
            key={object.id}
            data-slot="object"
            ref={index === AFFECTED_SHOWN ? firstUnfolded : undefined}
            tabIndex={index === AFFECTED_SHOWN ? -1 : undefined}
          >
            <span data-slot="object-type">{object.resource.type}</span>
            <code data-slot="object-name">{objectName(object)}</code>
            {object.detail && <p data-slot="object-detail">{object.detail}</p>}
          </li>
        ))}
      </ul>
      {hidden > 0 && (
        <button
          type="button"
          data-size="sm"
          data-slot="show-more"
          className="ghost"
          onClick={unfold}
        >
          Show {hidden} more
        </button>
      )}
      {hidden === 0 && unsent > 0 && (
        <p data-slot="unsent">and {unsent} more</p>
      )}
    </section>
  );
}

/**
 * Add to or remove from the selection, and "Review this issue", which hands
 * this issue alone to the assistant. The result of that hand-off shows here
 * while it is this issue's.
 */
function DetailActions({
  issue,
  selection,
  review,
}: {
  issue: IssueSummary;
  selection?: { selected: boolean; disabled: boolean; onToggle: () => void };
  review?: { handoff: Handoff; onReview: () => void };
}) {
  const handoff = review?.handoff;
  const sending = handoff?.status === 'sending';
  // The last hand-off, if it was this issue's from its detail.
  const own =
    handoff &&
    handoff.status !== 'idle' &&
    handoff.from === 'detail' &&
    handoff.issue === issueKey(issue)
      ? handoff
      : undefined;
  return (
    <div data-slot="actions">
      <div data-slot="buttons">
        {selection && (
          <button
            type="button"
            data-size="sm"
            data-slot="select"
            // The selection is frozen while a review is sent.
            disabled={selection.disabled || sending}
            onClick={selection.onToggle}
          >
            {selection.selected ? 'Remove from selection' : 'Add to selection'}
          </button>
        )}
        {review && (
          <button
            type="button"
            data-size="sm"
            data-slot="review"
            className="primary"
            disabled={sending}
            onClick={review.onReview}
          >
            {own?.status === 'sending' && <SpinnerIcon size={12} />}
            Review this issue
          </button>
        )}
      </div>
      {own?.status === 'handed' && (
        <p data-slot="handoff" data-tone="success">
          <CheckIcon slot="handoff-icon" size={12} />
          {HANDED_MESSAGE}
        </p>
      )}
      {own?.status === 'failed' && (
        <p data-slot="handoff" data-tone="danger">
          <XCircleIcon slot="handoff-icon" size={12} />
          {own.message}
        </p>
      )}
    </div>
  );
}
