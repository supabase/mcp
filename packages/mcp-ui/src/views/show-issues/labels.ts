/**
 * The issues view's words: each type's and severity's name, counts of
 * things, and the lines built from them.
 */
import type { IssueSummary } from '@supabase/mcp-server-supabase/show-issues';
import type { AffectedObject, IssueCheck, IssueType } from './issues-schema';

/**
 * Each type's name, as its filter button, the fit heading, a check's notice
 * and an issue's meta line show it.
 */
export const TYPE_NAMES: Record<IssueType, string> = {
  all: 'All',
  security: 'Security',
  performance: 'Performance',
  health: 'Health',
};

const SEVERITY_LABELS: Record<IssueSummary['severity'], string> = {
  critical: 'Error',
  warning: 'Warning',
};

/** "1 issue", "3 issues". */
export const plural = (count: number, noun: string) =>
  `${count} ${count === 1 ? noun : `${noun}s`}`;

/** "Health checks could not be read: …", for a category the server couldn't read. */
export function checkNotice(check: IssueCheck) {
  const text = `${TYPE_NAMES[check.type]} checks could not be read`;
  return check.reason ? `${text}: ${check.reason}` : `${text}.`;
}

/** Fit layout's heading, which names the type it shows ("Security issues"). */
export const fitHeading = (type: IssueType) =>
  type === 'all' ? 'Issues' : `${TYPE_NAMES[type]} issues`;

/** "Security · Error · 3 findings", the line under an issue's title. */
export function issueMeta(issue: IssueSummary) {
  return [
    TYPE_NAMES[issue.category],
    SEVERITY_LABELS[issue.severity],
    plural(issue.affected_count, 'finding'),
  ].join(' · ');
}

/** `schema.name`, or the name alone for an object outside a schema. */
export const objectName = ({ resource }: AffectedObject) =>
  resource.schema ? `${resource.schema}.${resource.name}` : resource.name;
