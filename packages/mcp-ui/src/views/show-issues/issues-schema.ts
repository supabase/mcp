/**
 * Parses what the server sends the issues view: the `show_issues` view data
 * and each `app_paginate_issues` page. The view and the server can be
 * different versions (a cached view, a saved chat, a self-hosted server), so
 * nothing is cast. Only the rows are required; every other part falls back on
 * its own, and a row that can't be read is dropped and counted.
 */
import type {
  Issue,
  IssueCounts,
  IssueSummary,
  IssuesPage,
  PagingScope,
  PromptContext,
  ShowIssuesViewData,
} from '@supabase/mcp-server-supabase/show-issues';
import { z } from 'zod';

export type { IssueSummary } from '@supabase/mcp-server-supabase/show-issues';
export type IssueCategory = IssueSummary['category'];
export type IssueType = 'all' | IssueCategory;
export type IssueCheck = IssuesPage['checks'][number];

/** A row's identity: its category and check id. */
export type IssueKey = `${IssueCategory}:${string}`;

export const issueKey = (issue: IssueSummary): IssueKey =>
  `${issue.category}:${issue.id}`;

/** Whether the list of `type` has `issue`: the list of `all` has every one. */
export const isOfType = (issue: IssueSummary, type: IssueType) =>
  type === 'all' || issue.category === type;

export const OUT_OF_STEP_MESSAGE =
  'This view and the server are out of step. Ask the assistant to show the issues again.';

export const categorySchema = z.enum(['security', 'performance', 'health']);
export const filterSchema = z.enum(['all', ...categorySchema.options]);
export const severitySchema = z.enum(['warning', 'critical']);

export const count = z.number().int().nonnegative();

/** Absent when missing or not the expected type. */
const optional = <T extends z.ZodType>(schema: T) =>
  schema.optional().catch(undefined);

const issueSummarySchema = z.object({
  id: z.string(),
  category: categorySchema,
  title: z.string(),
  severity: severitySchema,
  affected_count: count,
});

const checkSchema = z.object({
  type: categorySchema,
  status: z.enum(['complete', 'unavailable', 'unsupported']),
  reason: optional(z.string()),
});

/**
 * Each category's count: a number, `null` when its check failed, absent when
 * the platform doesn't offer it. A count that can't be read is absent too.
 */
const countsSchema = z.object({
  all: count,
  security: optional(count.nullable()),
  performance: optional(count.nullable()),
  health: optional(count.nullable()),
});

const pageSchema = z.object({
  // Rows are read one by one below, so one bad row doesn't fail the page.
  issues: z.array(z.unknown()),
  total: optional(count),
  counts: optional(countsSchema),
  checks: z.array(z.unknown()).catch([]),
  next_cursor: z.string().nullable().catch(null),
});

const projectSchema = z.object({
  id: z.string(),
});

const contextSchema = z.object({
  project: projectSchema,
  connection: optional(
    z.object({
      readOnly: z.boolean(),
      scopedProjectId: z.string().nullable(),
    })
  ),
});

const pagingSchema = z.object({
  type: filterSchema,
  project_id: z.string().nullable(),
});

const viewDataSchema = z.object({
  page: z.unknown(),
  paging: optional(pagingSchema),
  opened: optional(z.object({ at: z.number(), project: z.string() })),
  conversation_scope: optional(z.string().min(1)),
  context: z.unknown(),
});

/** An `IssuesPage` as the view reads it: only `issues` is always there. */
export type ParsedIssuesPage = {
  issues: IssueSummary[];
  /** Issues that match the page's `type`. Absent rather than guessed. */
  total?: number;
  /**
   * How many issues each category of the whole project has, on a first page
   * only (not after a cursor), and absent from an older server's.
   */
  counts?: IssueCounts;
  checks: IssueCheck[];
  /** `null` on the last page. */
  next_cursor: string | null;
};

/** The prompt context as the view reads it: the project id at least. */
export type ParsedPromptContext = {
  project: PromptContext['project'];
  connection?: PromptContext['connection'];
};

export type ParsedViewData = {
  page: ParsedIssuesPage;
  /**
   * What to page and refresh with. Absent from an older server's data: the
   * view then can't load more and asks for a new view instead of guessing.
   */
  paging?: PagingScope;
  /** Absent: the view doesn't take part in retiring older views. */
  opened?: ShowIssuesViewData['opened'];
  /** The host's conversation id; absent on hosts that send none. */
  conversation_scope?: string;
  /** Absent when the server's context can't be read. */
  context?: ParsedPromptContext;
};

/** One object an issue affects, as the server names it. */
export type AffectedObject = Issue['affected'][number];

const affectedSchema = z.object({
  id: z.string(),
  resource: z.object({
    type: z.string(),
    name: z.string(),
    schema: z.string().nullable(),
  }),
  detail: z.string(),
  severity: z.enum(['info', 'warning', 'critical']),
});

/**
 * Whether `url` is an `https:` link: a link the host opens must be a web
 * page. Any other docs link is dropped as it is read.
 */
const isHttps = (url: string) => {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
};

const issueSchema = z.object({
  id: z.string(),
  category: categorySchema,
  description: z.string().catch(''),
  docs_url: optional(z.string().refine(isHttps)),
  affected_count: optional(count),
  // Read one by one below, so one bad object doesn't fail the issue.
  affected: z.array(z.unknown()).catch([]),
});

/**
 * An `app_get_issue` result as the detail reads it. The title, severity and
 * category come from the row that opened it; this adds the rest.
 */
export type ParsedIssue = {
  id: string;
  category: IssueCategory;
  /** Empty when the server sent none. */
  description: string;
  /** Absent when missing, or not an `https:` link. */
  docs_url?: string;
  /** Most severe first, at most the server's cap. */
  affected: AffectedObject[];
  /** Every affected object, shown or not; absent when missing. */
  affected_count?: number;
};

/**
 * Parses an `app_get_issue` result. Throws `OUT_OF_STEP_MESSAGE` when it
 * isn't an issue at all; an affected object that can't be read is left out.
 */
export function parseIssue(raw: unknown): ParsedIssue {
  const parsed = issueSchema.safeParse(raw);
  if (!parsed.success) throw outOfStep();
  const { affected, docs_url, affected_count, ...rest } = parsed.data;
  return {
    ...rest,
    ...(docs_url !== undefined && { docs_url }),
    ...(affected_count !== undefined && { affected_count }),
    affected: affected.flatMap((object) => {
      const parsed = affectedSchema.safeParse(object);
      return parsed.success ? [parsed.data] : [];
    }),
  };
}

/** A parsed page and how many of its rows couldn't be read. */
export type PageResult = { page: ParsedIssuesPage; dropped: number };

export type ViewDataResult = { data: ParsedViewData; dropped: number };

const outOfStep = () => new Error(OUT_OF_STEP_MESSAGE);

/**
 * Parses an `app_paginate_issues` result. Throws `OUT_OF_STEP_MESSAGE` when
 * it isn't a page at all.
 */
export function parseIssuesPage(raw: unknown): PageResult {
  const parsed = pageSchema.safeParse(raw);
  if (!parsed.success) throw outOfStep();
  const { issues: rows, checks, ...rest } = parsed.data;

  const issues: IssueSummary[] = [];
  for (const row of rows) {
    const issue = issueSummarySchema.safeParse(row);
    if (issue.success) issues.push(issue.data);
  }
  return {
    page: {
      ...rest,
      issues,
      checks: checks.flatMap((check) => {
        const parsed = checkSchema.safeParse(check);
        return parsed.success ? [parsed.data] : [];
      }),
    },
    dropped: rows.length - issues.length,
  };
}

/**
 * Parses the view data `show_issues` sends. The context is absent when it
 * isn't readable. Throws `OUT_OF_STEP_MESSAGE` when the data or its page isn't
 * readable at all.
 */
export function parseViewData(raw: unknown): ViewDataResult {
  const parsed = viewDataSchema.safeParse(raw);
  if (!parsed.success) throw outOfStep();
  const { page, dropped } = parseIssuesPage(parsed.data.page);

  const context = contextSchema.safeParse(parsed.data.context);
  return {
    data: {
      page,
      paging: parsed.data.paging,
      opened: parsed.data.opened,
      conversation_scope: parsed.data.conversation_scope,
      context: context.success ? context.data : undefined,
    },
    dropped,
  };
}

// Compile-time checks that the schemas still match the server's types, so a
// change on either side fails the type check. The server's values must parse
// into the view's types, and a complete view value must be a server value.
type Assert<T extends true> = T;
type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
export type SchemaChecks = [
  Assert<Mutual<z.output<typeof issueSummarySchema>, IssueSummary>>,
  Assert<Mutual<z.output<typeof checkSchema>, IssueCheck>>,
  Assert<Mutual<z.output<typeof countsSchema>, IssueCounts>>,
  Assert<Mutual<z.output<typeof categorySchema>, IssueCategory>>,
  Assert<IssuesPage extends ParsedIssuesPage ? true : false>,
  Assert<Required<ParsedIssuesPage> extends IssuesPage ? true : false>,
  Assert<PromptContext extends ParsedPromptContext ? true : false>,
  Assert<Required<ParsedPromptContext> extends PromptContext ? true : false>,
  Assert<
    z.output<typeof contextSchema> extends ParsedPromptContext ? true : false
  >,
  Assert<Mutual<z.output<typeof projectSchema>, PromptContext['project']>>,
  Assert<Mutual<z.output<typeof pagingSchema>, PagingScope>>,
  Assert<ShowIssuesViewData extends ParsedViewData ? true : false>,
  Assert<Mutual<z.output<typeof affectedSchema>, AffectedObject>>,
  Assert<Issue extends ParsedIssue ? true : false>,
];
