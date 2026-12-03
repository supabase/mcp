/**
 * View tools: tools a view registers with its host, for the model to call.
 *
 * `app.registerTool` from `@modelcontextprotocol/ext-apps` serves them over
 * MCP Apps and mirrors them to WebMCP (`document.modelContext`) where the
 * browser has it. It removes the mirror when the tool is disabled or the app
 * closes.
 */
import type { App } from '@modelcontextprotocol/ext-apps';

/** A view tool. It takes no input. */
export type ViewTool = {
  name: string;
  /** Hosts may show the model only the first line, so it must stand alone. */
  description: string;
  /**
   * Returns the text the model sees, and throws to report failure; the
   * error's message is what the model sees then.
   */
  handler: () => Promise<string>;
};

/** Disables a view tool everywhere it was registered. */
export type ViewToolHandle = { disable: () => void };

/**
 * Registers `tool` with the host (`app.registerTool`), turning its text or
 * error into a tool result. Call it before the view connects: the handshake
 * then declares the tools capability. Views give their tools to
 * `useMcpView`, which calls this.
 */
export function registerViewTool(app: App, tool: ViewTool): ViewToolHandle {
  return app.registerTool(
    tool.name,
    { description: tool.description },
    async () => {
      try {
        return { content: [{ type: 'text', text: await tool.handler() }] };
      } catch (err) {
        return {
          content: [
            {
              type: 'text',
              text: err instanceof Error ? err.message : String(err),
            },
          ],
          isError: true,
        };
      }
    }
  );
}
