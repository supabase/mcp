import { useId } from 'react';
import type { IssueSummary } from './issues-schema';
import { issueMeta } from './labels';
import { SeverityIndicator } from './SeverityIndicator';

/** How `usePaneFocus` finds rows in the list pane, and their checkboxes. */
export const ROW_SELECTORS = {
  row: '.issue-row',
  checkbox: 'input[data-slot="checkbox"]',
} as const;

/**
 * One issue: the severity bars, the title on one line and its category,
 * severity and findings under it. Where issues can be selected, a checkbox
 * labelled by the title comes first, and the whole row toggles it.
 */
export function IssueRow({
  issue,
  checkbox,
}: {
  issue: IssueSummary;
  checkbox?: {
    checked: boolean;
    onToggle: (issue: IssueSummary) => void;
    disabled?: boolean;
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
    <li className="issue-row">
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
    </li>
  );
}
