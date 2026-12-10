import type { CallToolResult } from '@modelcontextprotocol/client';
import type { App } from '@modelcontextprotocol/ext-apps';
import { parseToolResult, readToolError } from './tool-result';

/** Calls a tool on the originating server and parses its JSON result. */
export type CallTool = <R>(
  name: string,
  args: Record<string, unknown>
) => Promise<R>;

/**
 * Calls a tool on the originating server and returns the whole result, for a
 * view whose data is in `_meta` (see `readViewData`).
 */
export type CallToolForResult = (
  name: string,
  args: Record<string, unknown>
) => Promise<CallToolResult>;

/** A tool error result, with the server's error code if it sent one. */
export class ToolCallError extends Error {
  /** See `readToolError`. */
  readonly code: string | undefined;

  constructor(message: string, code?: string) {
    super(message);
    this.name = 'ToolCallError';
    this.code = code;
  }
}

/**
 * Calls a tool on the originating server and parses its JSON text result.
 * Throws on transport errors, and a `ToolCallError` on tool errors (including
 * unknown tools and rejected arguments): `app.callServerTool` returns those
 * as `isError` results rather than throwing.
 */
export async function callTool<T>(
  app: App,
  name: string,
  args: Record<string, unknown>,
  meta?: Record<string, unknown>
): Promise<T> {
  return parseToolResult<T>(await callToolForResult(app, name, args, meta));
}

/**
 * Like `callTool`, but returns the whole result instead of parsing its text.
 * Throws as `callTool` does on transport and tool errors.
 */
export async function callToolForResult(
  app: App,
  name: string,
  args: Record<string, unknown>,
  meta?: Record<string, unknown>
): Promise<CallToolResult> {
  const result = await app.callServerTool({
    name,
    arguments: args,
    ...(meta && Object.keys(meta).length > 0 ? { _meta: meta } : {}),
  });
  if (result.isError) {
    const { message, code } = readToolError(result);
    throw new ToolCallError(message, code);
  }
  return result;
}
