import { useId } from 'react';
import { ChevronRightIcon } from '../../shared/icons';
import { type IssueSummary, issueKey } from './issues-schema';
import { SeverityIndicator } from './SeverityIndicator';

const CATEGORY_LABELS: Record<IssueSummary['category'], string> = {
  security: 'Security',
  performance: 'Performance',
  health: 'Health',
};

const SEVERITY_LABELS: Record<IssueSummary['severity'], string> = {
  critical: 'Error',
  warning: 'Warning',
};

/** "Security · Error · 3 findings", the line under an issue's title. */
export function issueMeta(issue: IssueSummary) {
  const findings = `${issue.affected_count} ${issue.affected_count === 1 ? 'finding' : 'findings'}`;
  return [
    CATEGORY_LABELS[issue.category],
    SEVERITY_LABELS[issue.severity],
    findings,
  ].join(' · ');
}

/**
 * One issue: the severity bars, the title on one line and its category,
 * severity and findings under it. Where issues can be selected, a checkbox
 * labelled by the title comes first, and the whole row toggles it. With
 * `details` (fill layout), the row ends in a separate button, beside the
 * row's main area rather than in it, that opens the issue's detail.
 */
export function IssueRow({
  issue,
  checkbox,
  details,
}: {
  issue: IssueSummary;
  checkbox?: {
    checked: boolean;
    onToggle: (issue: IssueSummary) => void;
    disabled?: boolean;
  };
  details?: {
    /** This issue's detail is the one open. */
    current: boolean;
    onOpen: (issue: IssueSummary) => void;
  };
}) {
  const id = useId();
  const body = (
    <>
      <SeverityIndicator severity={issue.severity} />
      <span data-slot="text">
        <span data-slot="title" id={`${id}-title`} title={issue.title}>
          {issue.title}
        </span>
        <span data-slot="meta" id={`${id}-meta`}>
          {issueMeta(issue)}
        </span>
      </span>
    </>
  );
  return (
    <li className="issue-row" data-details={details ? true : undefined}>
      {checkbox ? (
        <label data-slot="target">
          <input
            type="checkbox"
            data-slot="checkbox"
            checked={checkbox.checked}
            disabled={checkbox.disabled}
            aria-labelledby={`${id}-title`}
            aria-describedby={`${id}-meta`}
            onChange={() => checkbox.onToggle(issue)}
          />
          {body}
        </label>
      ) : (
        <div data-slot="body">{body}</div>
      )}
      {details && (
        <button
          type="button"
          data-slot="details"
          // Where focus goes back to when the detail closes.
          data-issue={issueKey(issue)}
          aria-label={`Details for ${issue.title}`}
          aria-current={details.current || undefined}
          onClick={() => details.onOpen(issue)}
        >
          <ChevronRightIcon />
        </button>
      )}
    </li>
  );
}
