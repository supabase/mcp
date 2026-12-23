import { maskDataLiterals } from './sql-data-literals.js';
import { lexSql, type SqlScan } from './sql-lexer.js';

/** Adapted from supabase/supabase apps/studio (SQLEditor.constants.ts, SQLEditor.utils.ts, lib/helpers.ts), Apache-2.0. */

const sqlIdentifier = String.raw`(?:"(?:[^"]|"")+"|[a-z_\u0080-\uffff][\w$\u0080-\uffff]*)`;
// Postgres needs no whitespace between a keyword and a quoted identifier.
const gap = String.raw`(?:\s+|(?=")|(?<="))`;
const wordEnd = String.raw`(?![\w$\u0080-\uffff])`;

// Match starts only: no candidate is allowed to rescan the remaining SQL.
const directDropColumnRegex = new RegExp(
  String.raw`^\s*alter\s+table${gap}(?:if\s+exists${gap})?(?:only${gap})?${sqlIdentifier}(?:\s*\.\s*${sqlIdentifier})?${gap}drop${gap}(?!constraint(?![\w$\u0080-\uffff]))(?:column${gap})?(?:if\s+exists${gap})?${sqlIdentifier}(?:${gap}(?:cascade|restrict))?\s*$`,
  'i'
);
const destructiveStatementStart = new RegExp(
  String.raw`^\s*(drop|delete|truncate)${wordEnd}`,
  'i'
);
const alterTableStart = new RegExp(
  String.raw`(?:^|;)\s*alter\s+table${gap}`,
  'i'
);
const dropColumn = new RegExp(
  String.raw`(?<![\w$\u0080-￿])drop\s+column${wordEnd}`,
  'i'
);
const quotedDestructiveStart =
  /['"]\s*(drop\b|delete\b|truncate\b|alter\s+table\b)/gi;
const dollarDestructiveStart =
  /execute\s+\$\w*\$\s*(drop\b|delete\b|truncate\b|alter\s+table\b)/gi;
const concatDestructiveStart = /\b(drop|delete|truncate|alter\s+table)\b/gi;

function hasDestructiveStart(sql: string, starts: RegExp): boolean {
  starts.lastIndex = 0;
  let firstAlterEnd = -1;
  let match: RegExpExecArray | null;
  while ((match = starts.exec(sql)) !== null) {
    if (!/^alter/i.test(match[1]!)) {
      return true;
    }
    if (firstAlterEnd === -1) {
      firstAlterEnd = starts.lastIndex;
    }
  }
  // Only the earliest ALTER matters: every later suffix is contained in it.
  return (
    firstAlterEnd !== -1 && /\bdrop\s+column\b/i.test(sql.slice(firstAlterEnd))
  );
}

// splitStatements blanks quoted identifiers, so an empty one has to match.
const updateIdentifier = String.raw`(?:"(?:[^"]|"")*"|[\w]+)`;
const updateTable = String.raw`${updateIdentifier}(?:\.${updateIdentifier})?`;
// An UPDATE target is t, t *, ONLY t or ONLY (t): relation_expr in Postgres's
// gram.y. It takes the whitespace after it, which * and ) do not need.
const updateTarget = String.raw`(?:only\s*\(\s*${updateTable}\s*\)\s*|(?:only${gap})?${updateTable}(?:\s*\*\s*|${gap}))`;
const updateWithoutWhereRegex = new RegExp(
  String.raw`(?:^|;)\s*update${gap}${updateTarget}(?:(?:as${gap})?${updateIdentifier}${gap})?set${gap}[\w\W]+?(?!\s*where\s)`,
  'is'
);

function removeComments(sql: string, scan: SqlScan): string {
  let parts: string[] | undefined;
  let offset = 0;
  for (const span of scan.spans) {
    if (span.kind === 'line-comment' || span.kind === 'block-comment') {
      (parts ??= []).push(sql.slice(offset, span.start));
      offset = span.end;
    }
  }
  if (!parts) return sql;
  parts.push(sql.slice(offset));
  return parts.join('');
}

export function removeCommentsFromSql(sql: string): string {
  return removeComments(sql, lexSql(sql));
}

function checkDestructiveQueryFromScan(sql: string, scan: SqlScan): boolean {
  const cleanedSql = maskDataLiterals(sql, scan);
  // Retain the broad explicit-column warning, but search its suffix only once.
  const alter = alterTableStart.exec(cleanedSql);
  if (
    alter &&
    dropColumn.test(cleanedSql.slice(alter.index + alter[0].length))
  ) {
    return true;
  }

  for (const statement of cleanedSql.split(';')) {
    if (
      destructiveStatementStart.test(statement) ||
      directDropColumnRegex.test(statement)
    ) {
      return true;
    }
    const execute = /execute\s+/i.exec(statement);
    if (
      execute &&
      (hasDestructiveStart(
        statement.slice(execute.index + execute[0].length),
        quotedDestructiveStart
      ) ||
        hasDestructiveStart(statement, dollarDestructiveStart))
    ) {
      return true;
    }
  }

  // These original patterns allow semicolons inside their arguments. Consume
  // through the first closing parenthesis and its statement suffix, preserving
  // literal concatenation without revisiting overlapping call starts.
  const calls = /execute\s+(format|concat(?:_ws)?)\s*\([^)]*(?:\)[^;]*|$)/gi;
  let call: RegExpExecArray | null;
  while ((call = calls.exec(cleanedSql)) !== null) {
    if (
      hasDestructiveStart(
        call[0],
        call[1]!.toLowerCase() === 'format'
          ? quotedDestructiveStart
          : concatDestructiveStart
      )
    ) {
      return true;
    }
  }
  return false;
}

export function checkDestructiveQuery(sql: string): boolean {
  return checkDestructiveQueryFromScan(sql, lexSql(sql));
}

const valueDollarQuoteStatement = new RegExp(
  String.raw`^\s*(?:update${wordEnd}|explain(?![\w$\u0080-\uffff]))`,
  'i'
);

// Unmasked dollar bodies still expose their semicolons to this policy:
// UPDATE statements inside DO bodies must remain visible. Comments collapse
// to a space, and dollar values in UPDATE and EXPLAIN are masked so a WHERE
// or semicolon in a value cannot change the statement classification.
function splitStatements(sql: string, scan: SqlScan): string[] {
  if (scan.unterminated && scan.unterminated !== 'block-comment') {
    // Keep the historical plain-split fallback for incomplete quoted input.
    const masked = scan.spans
      .map((span) =>
        span.kind === 'string' ||
        span.kind === 'e-string' ||
        span.kind === 'quoted-identifier'
          ? span.kind === 'quoted-identifier'
            ? '""'
            : "''"
          : sql.slice(span.start, span.end)
      )
      .join('');
    return masked.split(';');
  }
  const statements: string[] = [];
  let blanked = '';
  // Safe to cache per statement: prefix settles before any dollar-quote span.
  let valueStatement: boolean | undefined;
  const append = (text: string) => {
    let offset = 0;
    for (let separator = text.indexOf(';'); separator >= 0; ) {
      blanked += text.slice(offset, separator);
      statements.push(blanked);
      blanked = '';
      valueStatement = undefined;
      offset = separator + 1;
      separator = text.indexOf(';', offset);
    }
    blanked += text.slice(offset);
  };

  for (const span of scan.spans) {
    switch (span.kind) {
      case 'code':
        append(sql.slice(span.start, span.end));
        break;
      case 'line-comment':
      case 'block-comment':
        blanked += ' ';
        break;
      case 'string':
      case 'e-string':
        blanked += "''";
        break;
      case 'quoted-identifier':
        blanked += '""';
        break;
      case 'dollar-body': {
        const tagEnd = sql.indexOf('$', span.start + 1) + 1;
        const tag = sql.slice(span.start, tagEnd);
        if ((valueStatement ??= valueDollarQuoteStatement.test(blanked))) {
          blanked += tag + tag;
        } else {
          append(sql.slice(span.start, span.end));
        }
        break;
      }
    }
  }
  statements.push(blanked);
  return statements;
}

// Unmasked dollar bodies and the unterminated fallback can keep comment markers.
function stripCommentMarkers(statement: string): string {
  return statement.replace(/--|\/\*|\*\//g, ' ').trim();
}

const whereOrParen =
  /(?<![\w$\u0080-\uffff])where(?![\w$\u0080-\uffff])|[()]/gi;

// Only a WHERE outside parentheses limits the UPDATE's rows: one inside a
// subquery in SET, FROM or RETURNING does not. splitStatements has already
// masked string literals, quoted identifiers and dollar-quoted values, so
// their parentheses do not count. Unbalanced parentheses before a WHERE leave
// the depth off zero, which counts as no WHERE and keeps the confirmation.
function hasTopLevelWhere(statement: string): boolean {
  let depth = 0;
  for (const [token] of statement.matchAll(whereOrParen)) {
    if (token === '(') depth++;
    else if (token === ')') depth--;
    else if (depth === 0) return true;
  }
  return false;
}

function isUpdateWithoutWhereFromScan(sql: string, scan: SqlScan): boolean {
  return splitStatements(sql, scan).some((raw) => {
    const statement = stripCommentMarkers(raw);
    return (
      statement.toLowerCase().startsWith('update') &&
      updateWithoutWhereRegex.test(statement) &&
      !hasTopLevelWhere(statement)
    );
  });
}

export function isUpdateWithoutWhere(sql: string): boolean {
  return isUpdateWithoutWhereFromScan(sql, lexSql(sql));
}

const explainStart = /^\s*explain(?![\w$\u0080-\uffff])\s*/i;
const legacyExplainOptions =
  /^(?:(analy[sz]e)(?![\w$\u0080-\uffff])\s*)?(?:verbose(?![\w$\u0080-\uffff])\s*)?/i;

type Explain =
  | { kind: 'plan' }
  | { kind: 'analyze'; body: string }
  | { kind: 'unparsed' };

// Only ANALYZE runs the statement: https://www.postgresql.org/docs/current/sql-explain.html
// `statement` comes from splitStatements, so literals are already blanked.
function parseExplain(statement: string): Explain | undefined {
  const start = explainStart.exec(statement);
  if (!start) {
    return undefined;
  }
  const rest = statement.slice(start[0].length);
  if (!rest.startsWith('(')) {
    const legacy = legacyExplainOptions.exec(rest)!;
    return legacy[1]
      ? { kind: 'analyze', body: rest.slice(legacy[0].length) }
      : { kind: 'plan' };
  }
  const close = rest.indexOf(')');
  if (close === -1) {
    return { kind: 'unparsed' };
  }
  let analyze = false;
  for (const option of rest.slice(1, close).split(',')) {
    const [name = '', value, ...extra] = option.trim().split(/\s+/);
    if (!/^[a-z_]\w*$/i.test(name) || extra.length > 0) {
      return { kind: 'unparsed' };
    }
    if (!/^analy[sz]e$/i.test(name)) {
      continue;
    }
    const flag = value?.toLowerCase();
    if (
      flag === undefined ||
      flag === 'true' ||
      flag === 'on' ||
      flag === '1'
    ) {
      analyze = true;
    } else if (flag !== 'false' && flag !== 'off' && flag !== '0') {
      return { kind: 'unparsed' };
    }
  }
  return analyze
    ? { kind: 'analyze', body: rest.slice(close + 1) }
    : { kind: 'plan' };
}

/** `statement` has quoted spans and comments masked by the shared lexer. */
export function isPlannerOnlyExplainStatement(statement: string): boolean {
  return parseExplain(statement)?.kind === 'plan';
}

export function isDestructiveSql(sql: string): boolean {
  const scan = lexSql(sql);
  let hasStatement = false;
  let onlyPlans = true;
  for (const raw of splitStatements(sql, scan)) {
    const statement = stripCommentMarkers(raw);
    if (!statement) continue;
    hasStatement = true;
    const explain = parseExplain(statement);
    if (explain?.kind === 'unparsed') return true;
    if (explain?.kind === 'analyze') {
      const bodyScan = lexSql(explain.body);
      if (
        checkDestructiveQueryFromScan(explain.body, bodyScan) ||
        isUpdateWithoutWhereFromScan(explain.body, bodyScan)
      ) {
        return true;
      }
    }
    if (explain?.kind !== 'plan') onlyPlans = false;
  }
  if (hasStatement && onlyPlans) return false;
  return (
    checkDestructiveQueryFromScan(sql, scan) ||
    isUpdateWithoutWhereFromScan(sql, scan)
  );
}
