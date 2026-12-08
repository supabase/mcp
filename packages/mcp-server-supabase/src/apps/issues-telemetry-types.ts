/**
 * Telemetry types of the issues view only. Grouped as
 * `McpAppsTelemetry.Issues` by `telemetry-types.ts`; import them from
 * `telemetry.ts`.
 *
 * A leaf, like `telemetry-types.ts`: the views type-check it from source.
 */

/** Who asked the issues view to refresh: the user's button or the model. */
export type RefreshTrigger = 'user' | 'agent';
