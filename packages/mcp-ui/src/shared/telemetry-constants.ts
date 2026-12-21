/**
 * Every product event the views send, each with the schema of its
 * properties. An event or property not declared here is never sent (see
 * `capture` in `telemetry.ts`).
 */
import { z } from 'zod';
import {
  categorySchema,
  count,
  severitySchema,
} from '../views/show-issues/issues-schema';
import { lintNameSchema } from '../views/show-issues/telemetry';

/**
 * A view's events, each with the schema of its own properties. Only the
 * properties a schema declares are sent, each only when its schema parses the
 * value (as the schema's output); a value it doesn't parse (a host's or
 * server's that the types don't know) is left out, so it can't carry free
 * text. The same property name can mean something else in another event.
 */
export type EventSchemas = Readonly<Record<string, z.ZodObject>>;

export const displayModeSchema = z.enum(['inline', 'fullscreen', 'pip']);
/**
 * What changed a view's display mode: its expand button (the only request a
 * view makes), or the host by itself, on load (Claude's
 * `preferredDisplayMode`, ChatGPT's `openai/ui` list) or from its own controls.
 */
const displayModeSourceSchema = z.enum(['expand_button', 'host']);
export type DisplayModeSource = z.output<typeof displayModeSourceSchema>;
const linkDestinationSchema = z.enum(['studio', 'docs', 'other']);
export type LinkDestination = z.output<typeof linkDestinationSchema>;

/** The events every view has, all sent by `useMcpView`. */
export const generalEvents = {
  mcp_app_view_exposed: z.object({
    display_mode: displayModeSchema.optional(),
  }),
  /**
   * The host shows the view in a new mode. Not sent for the mode the view
   * opens in, which `mcp_app_view_exposed` carries.
   */
  mcp_app_display_mode_updated: z.object({
    from: displayModeSchema,
    to: displayModeSchema,
    source: displayModeSourceSchema,
  }),
  /** The expand button's request came back with the mode unchanged. */
  mcp_app_display_mode_update_failed: z.object({}),
  /** The user asked to open a link; not confirmation that the host did. */
  mcp_app_link_clicked: z.object({
    destination: linkDestinationSchema,
    display_mode: displayModeSchema.optional(),
  }),
} satisfies EventSchemas;

export type GeneralEvents = typeof generalEvents;

/** A view's own events: any but the general ones, which it always has. */
export type OwnEvents = EventSchemas &
  Partial<Record<keyof GeneralEvents, never>>;

/** Who asked the issues view to refresh: the user's button or the model. */
const refreshTriggerSchema = z.enum(['user', 'agent']);
export type RefreshTrigger = z.output<typeof refreshTriggerSchema>;

export const issuesEvents = {
  mcp_app_followup_submitted: z.object({
    action: z.literal('review_selected'),
    outcome: z.enum(['sent', 'refused', 'invalid']),
    /** The number of issues sent: the selection. */
    selected_count: count,
    /**
     * The advisor lint names (e.g. `rls_disabled_in_public`), de-duplicated
     * once unknown ones are each sent as `REDACTED_LINT_NAME`.
     */
    lint_names: z
      .array(lintNameSchema)
      .transform((names) => [...new Set(names)]),
    /** The display mode when the review was sent. */
    display_mode: displayModeSchema.optional(),
  }),
  mcp_app_view_refresh_completed: z.object({
    trigger: refreshTriggerSchema,
    outcome: z.enum(['success', 'error']),
    /** The display mode when the refresh started. */
    display_mode: displayModeSchema.optional(),
  }),
  mcp_app_issue_clicked: z.object({
    lint_name: lintNameSchema,
    category: categorySchema,
    severity: severitySchema,
    affected_count: count,
    /** Selection size after the toggle. */
    selected_count: count,
    /** Whether the issue is selected now. */
    selected: z.boolean(),
    display_mode: displayModeSchema.optional(),
  }),
} satisfies OwnEvents;

export type IssuesEvents = typeof issuesEvents;
