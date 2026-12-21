import type { NotebookCell } from '../platform/types.js';
import { lexSql } from './sql-lexer.js';

type LogTimeRange = Extract<NotebookCell, { type: 'log' }>['time_range'];

export type QueryCell = Extract<NotebookCell, { type: 'database' | 'log' }>;

/** Only primary database cells can execute on the current project. */
export function isPrimaryDatabaseCell(cell: QueryCell, projectId: string) {
  return (
    cell.type === 'database' &&
    (cell.database_identifier === undefined ||
      cell.database_identifier === projectId)
  );
}

export function isQueryCell(cell: NotebookCell): cell is QueryCell {
  return cell.type === 'database' || cell.type === 'log';
}

/**
 * The SQL with its comments replaced by a space, so `applyRowLimit` can limit
 * a query that ends in `-- newest first`. Comment markers inside strings and
 * quoted names are not comments, and stay. Unchanged if the SQL does not lex
 * cleanly.
 */
export function withoutComments(sql: string): string {
  const { spans, unterminated } = lexSql(sql);
  if (unterminated) return sql;
  return spans
    .map((span) =>
      span.kind === 'line-comment' || span.kind === 'block-comment'
        ? ' '
        : sql.slice(span.start, span.end)
    )
    .join('');
}

/**
 * Whether the SQL holds more than one statement. Only code counts: semicolons
 * inside strings, quoted names, comments or dollar-quoted bodies do not, and
 * trailing semicolons are ignored. SQL that does not lex cleanly counts as
 * multiple, as it can't be shown to be one.
 */
export function hasMultipleSqlStatements(sql: string): boolean {
  const { spans, unterminated } = lexSql(sql);
  if (unterminated) return true;
  const code = spans
    .map((span) =>
      span.kind === 'code' ? sql.slice(span.start, span.end) : ' '
    )
    .join('');
  return code.trim().replace(/;+$/, '').includes(';');
}

/**
 * Whether the SQL starts like a read query: `select`, `with`, `values`,
 * `table`, `show` or `explain` (after comments and any opening parentheses,
 * as in `(select 1) union (select 2)`). A `do` or `call` is a single
 * statement that can still run anything, so it is not one.
 */
export function startsLikeReadQuery(sql: string): boolean {
  return /^[\s(]*(?:select|with|values|table|show|explain)\b/i.test(
    withoutComments(sql)
  );
}

/**
 * Appends `limit <n>` to a single `select` (or read-only `with` query) that
 * doesn't already limit its rows. Anything it can't reason about safely
 * (multiple statements, comments, writes, or any LIMIT/FETCH token) is
 * returned unchanged. Like Studio's auto-limit, `row_limit` is only a default:
 * an explicit LIMIT wins, and rows are never trimmed after the fetch.
 */
export function applyRowLimit(sql: string, limit: number): string {
  const { spans, unterminated } = lexSql(sql);
  if (unterminated) return sql;

  const cleanedSql = sql.trim().replaceAll('\n', ' ').replaceAll(/\s+/g, ' ');

  // Only code counts as syntax. Semicolons and keywords inside string
  // literals, quoted identifiers, or dollar-quoted bodies do not.
  const code = spans
    .map((span) =>
      span.kind === 'code' ? sql.slice(span.start, span.end) : ' '
    )
    .join('');
  const hasMultipleStatements = hasMultipleSqlStatements(sql);

  // A CTE can end in a write (`with x as (...) insert ...`), where a trailing
  // limit is invalid, so as in Studio, `with` only counts as a select when no
  // write keyword appears in its code. `select ... into` creates a table, so a
  // limit there would silently drop rows from it.
  const isSelectLike =
    (/^select\b/i.test(cleanedSql) && !/\binto\b/i.test(code)) ||
    (/^with\b/i.test(cleanedSql) &&
      !/\b(?:insert|update|delete|merge|into)\b/i.test(code));

  const shouldLimit =
    limit > 0 &&
    !/--|\/\*/.test(cleanedSql) &&
    !hasMultipleStatements &&
    isSelectLike &&
    // Stay conservative around subqueries and quoted text too: without a
    // parser, leaving an existing limit alone is safer than appending one.
    !/\b(?:limit|fetch)\b/i.test(cleanedSql);

  if (!shouldLimit) {
    return sql;
  }

  return `${sql.trim().replace(/;+$/, '')} limit ${limit};`;
}

/**
 * Returns the rows from a log query response, unwrapping a `{ result }`
 * envelope and throwing any error it reports.
 */
export function getLogCellRows(response: unknown): unknown {
  if (response === null || typeof response !== 'object') {
    return response;
  }

  if ('error' in response && response.error != null) {
    const error = response.error;
    let message: string | undefined;
    if (typeof error === 'string') {
      message = error;
    } else if (typeof error === 'object') {
      if ('message' in error && typeof error.message === 'string') {
        message = error.message;
      }
      if (!message && 'errors' in error && Array.isArray(error.errors)) {
        message = error.errors
          .flatMap((entry: unknown) =>
            entry !== null &&
            typeof entry === 'object' &&
            'message' in entry &&
            typeof entry.message === 'string'
              ? [entry.message]
              : []
          )
          .join('\n');
      }
    }
    // Preserve diagnostics for unfamiliar error shapes rather than returning
    // [object Object], so an agent can still use them to repair the cell.
    throw new Error(
      message || JSON.stringify(error) || 'The log query failed.'
    );
  }

  return 'result' in response ? response.result : response;
}

/** Resolves a log cell's time range to the window `queryLogs` expects. */
export function resolveLogCellWindow(range: LogTimeRange, now = new Date()) {
  if (range.type === 'absolute') {
    return { iso_timestamp_start: range.start, iso_timestamp_end: range.end };
  }

  const start = new Date(now);
  switch (range.unit) {
    case 'minute':
      start.setUTCMinutes(start.getUTCMinutes() - range.amount);
      break;
    case 'hour':
      start.setUTCHours(start.getUTCHours() - range.amount);
      break;
    case 'day':
      start.setUTCDate(start.getUTCDate() - range.amount);
      break;
    case 'week':
      start.setUTCDate(start.getUTCDate() - range.amount * 7);
      break;
    case 'month':
    case 'year': {
      // Clamp to the end of the target month, e.g. 31 Mar - 1 month = 28 Feb.
      const months = range.unit === 'year' ? range.amount * 12 : range.amount;
      const day = start.getUTCDate();
      start.setUTCDate(1);
      start.setUTCMonth(start.getUTCMonth() - months);
      const lastDay = new Date(
        Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 0)
      ).getUTCDate();
      start.setUTCDate(Math.min(day, lastDay));
      break;
    }
  }

  return {
    iso_timestamp_start: start.toISOString(),
    iso_timestamp_end: now.toISOString(),
  };
}
