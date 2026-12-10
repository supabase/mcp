import {
  EXTENSION_ID,
  RESOURCE_MIME_TYPE,
} from '@modelcontextprotocol/ext-apps/server';
import { getAppResources } from '../src/resources/app-resources.js';

/** The `ui://` URI of every MCP Apps view the server offers. */
export const VIEW_URIS = getAppResources().map((view) => view.uri);

/** A client that can render MCP Apps views. */
export const APPS_CLIENT_CAPABILITIES = {
  extensions: { [EXTENSION_ID]: { mimeTypes: [RESOURCE_MIME_TYPE] } },
};
