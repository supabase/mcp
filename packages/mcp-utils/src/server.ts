import {
  GetSkillRequestParamsSchema,
  ListSkillsRequestParamsSchema,
  SKILLS_EXTENSION_ID,
  SKILLS_GET_METHOD,
  SKILLS_LIST_METHOD,
} from '@modelcontextprotocol/core/ext/skills';
import type {
  Skill,
  SkillCacheScope,
} from '@modelcontextprotocol/core/ext/skills';
import {
  isCallToolResult,
  ProtocolError,
  ProtocolErrorCode,
  Server,
} from '@modelcontextprotocol/server';
import type {
  CallToolResult,
  ClientCapabilities,
  Implementation,
  InputRequiredResult,
  ListResourcesResult,
  ListResourceTemplatesResult,
  ListToolsResult,
  Tool as McpTool,
  ReadResourceResult,
  ServerCapabilities,
  ServerContext,
} from '@modelcontextprotocol/server';
import { z } from 'zod/v4';

import { isToolCallerError, ToolCallerError } from './errors.js';
import type { ExtractParams } from './types.js';
import { assertValidUri, compareUris, matchUriTemplate } from './util.js';
import { beginObservation } from './observation.js';
import type {
  ObservationEnd,
  ObservedMethod,
  ToolObservation,
  RequestObserver,
} from './observation.js';

export type Scheme = string;
export type Annotations = NonNullable<
  ListToolsResult['tools'][number]['annotations']
>;

export type Resource<Uri extends string = string, Result = unknown> = {
  uri: Uri;
  name: string;
  description?: string;
  mimeType?: string;
  /** MCP `_meta`, passed through verbatim in list results. */
  _meta?: Record<string, unknown>;
  read(uri: `${Scheme}://${Uri}`): Promise<Result>;
};

export type ResourceTemplate<Uri extends string = string, Result = unknown> = {
  uriTemplate: Uri;
  name: string;
  description?: string;
  mimeType?: string;
  /** MCP `_meta`, passed through verbatim in list results. */
  _meta?: Record<string, unknown>;
  read(
    uri: `${Scheme}://${Uri}`,
    params: {
      [Param in ExtractParams<Uri>]: string;
    }
  ): Promise<Result>;
};

export type SkillsServerConfig = {
  /** Catalog for `skills/list` and `skills/get`; cache fields are only sent on 2026-07-28. */
  list(): Promise<{
    skills: Skill[];
    ttlMs: number;
    cacheScope: SkillCacheScope;
  }>;
  /** Contents of a `skill://` file, or `undefined` if it isn't served. */
  read(
    uri: string
  ): Promise<ReadResourceResult['contents'][number] | undefined>;
};

export type Tool<
  Params extends z.ZodObject<any> = z.ZodObject<any>,
  // MCP spec restricts outputSchema to type "object" at the root level:
  // https://modelcontextprotocol.io/specification/2025-11-25/schema#tool-outputschema
  OutputSchema extends z.ZodObject<any> = z.ZodObject<any>,
  Fact = never,
> = {
  description: Prop<string>;
  annotations?: Annotations;
  parameters: Params;
  outputSchema: OutputSchema;
  /** If true, excludes the tool from `tools/list` while keeping it callable via `tools/call`. */
  hidden?: boolean;
  /**
   * MCP `_meta`, passed through verbatim in `tools/list`. Extensions such as
   * MCP Apps (`_meta.ui.resourceUri`) live here.
   */
  _meta?: Record<string, unknown>;
  /** MCP `_meta` merged onto `tools/call` results for this tool. */
  resultMeta?: Record<string, unknown>;
  /**
   * Executes the tool. `ctx` is the SDK's per-request `ServerContext`
   * (elicitation, multi-round-trip `requestState`, HTTP info, etc.) — most
   * tools ignore it.
   *
   * Returning an `InputRequiredResult` or a direct `CallToolResult` is
   * passed straight to the client instead of being JSON-wrapped; any other
   * value is wrapped as today (`{ content: [{ type: 'text', text:
   * JSON.stringify(value) }] }`).
   *
   * The optional observation handle records custom facts and sets an explicit
   * outcome. Its methods isolate sink failures and become inert after settlement.
   */
  execute: (
    params: z.infer<Params>,
    ctx: ServerContext,
    observation?: ToolObservation<Fact>
  ) => Promise<z.infer<OutputSchema> | InputRequiredResult | CallToolResult>;
};

/**
 * Helper function to define an MCP resource while preserving type information.
 */
export function resource<Uri extends string, Result>(
  uri: Uri,
  resource: Omit<Resource<Uri, Result>, 'uri'>
): Resource<Uri, Result> {
  return {
    uri,
    ...resource,
  };
}

/**
 * Helper function to define an MCP resource with a URI template while preserving type information.
 */
export function resourceTemplate<Uri extends string, Result>(
  uriTemplate: Uri,
  resource: Omit<ResourceTemplate<Uri, Result>, 'uriTemplate'>
): ResourceTemplate<Uri, Result> {
  return {
    uriTemplate,
    ...resource,
  };
}

/**
 * Helper function to define a JSON resource while preserving type information.
 */
export function jsonResource<Uri extends string, Result>(
  uri: Uri,
  resource: Omit<Resource<Uri, Result>, 'uri' | 'mimeType'>
): Resource<Uri, Result> {
  return {
    uri,
    mimeType: 'application/json' as const,
    ...resource,
  };
}

/**
 * Helper function to define a JSON resource with a URI template while preserving type information.
 */
export function jsonResourceTemplate<Uri extends string, Result>(
  uriTemplate: Uri,
  resource: Omit<ResourceTemplate<Uri, Result>, 'uriTemplate' | 'mimeType'>
): ResourceTemplate<Uri, Result> {
  return {
    uriTemplate,
    mimeType: 'application/json' as const,
    ...resource,
  };
}

/**
 * Helper function to define a list of resources that share a common URI scheme.
 */
export function resources<Scheme extends string>(
  scheme: Scheme,
  resources: (Resource | ResourceTemplate)[]
): (
  | Resource<`${Scheme}://${string}`>
  | ResourceTemplate<`${Scheme}://${string}`>
)[] {
  return resources.map((resource) => {
    if ('uri' in resource) {
      const url = new URL(resource.uri, `${scheme}://`);
      const uri = decodeURI(url.href) as `${Scheme}://${typeof resource.uri}`;

      return {
        ...resource,
        uri,
      };
    }

    const url = new URL(resource.uriTemplate, `${scheme}://`);
    const uriTemplate = decodeURI(
      url.href
    ) as `${Scheme}://${typeof resource.uriTemplate}`;

    return {
      ...resource,
      uriTemplate,
    };
  });
}

/**
 * Helper function to create a JSON resource response.
 */
export function jsonResourceResponse<Uri extends string, Response>(
  uri: Uri,
  response: Response
) {
  return {
    uri,
    mimeType: 'application/json',
    text: JSON.stringify(response),
  };
}

/**
 * Helper function to define an MCP tool while preserving type information.
 */
export function tool<
  Params extends z.ZodObject<any>,
  OutputSchema extends z.ZodObject<any>,
  Fact = never,
>(tool: Tool<Params, OutputSchema, Fact>) {
  return tool;
}

export type InitData = {
  clientInfo: Implementation;
  clientCapabilities: ClientCapabilities;
};

type ToolCallBaseDetails = {
  /**
   * The tool name the client sent. It may not be a registered tool, so it is
   * an unbounded, client-chosen value: don't use it as a metric label as-is.
   */
  name: string;
  arguments: Record<string, unknown>;
  /** Absent for unknown tools. */
  annotations?: Annotations;
};

type ToolCallSuccessDetails = ToolCallBaseDetails & {
  success: true;
  data: unknown;
};

type ToolCallErrorDetails = ToolCallBaseDetails & {
  success: false;
  error: unknown;
};

export type ToolCallDetails = ToolCallSuccessDetails | ToolCallErrorDetails;

export type InitCallback = (initData: InitData) => void | Promise<void>;
export type ToolCallCallback = (details: ToolCallDetails) => void;
export type PropCallback<T> = () => T | Promise<T>;
export type Prop<T> = T | PropCallback<T>;

export type McpServerOptions<Bucket extends string = never, Fact = never> = {
  /**
   * The name of the MCP server. This will be sent to the client as part of
   * the initialization process.
   */
  name: string;

  /**
   * The title of the MCP server. This is a human-readable name that can be
   * displayed in the client UI.
   *
   * If not provided, the name will be used as the title.
   */
  title?: string;

  /**
   * The version of the MCP server. This will be sent to the client as part of
   * the initialization process.
   */
  version: string;

  /**
   * Callback for when initialization has fully completed with the client.
   */
  onInitialize?: InitCallback;

  /**
   * Optional instructions describing how to use the server and its features.
   *
   * This can be used by clients to improve the LLM's understanding of available
   * tools, resources, etc. It can be thought of like a "hint" to the model.
   * For example, this information MAY be added to the system prompt.
   */
  instructions?: string;

  /**
   * Callback for after a tool is called.
   */
  onToolCall?: ToolCallCallback;

  /**
   * Resources to be served by the server. These can be defined as a static
   * object or as a function that dynamically returns the object synchronously
   * or asynchronously.
   *
   * If defined as a function, the function will be called whenever the client
   * asks for the list of resources or reads a resource. This allows for dynamic
   * resources that can change after the server has started.
   */
  resources?:
    | (Resource<string, unknown> | ResourceTemplate<string, unknown>)[]
    | ((
        ctx?: ServerContext
      ) =>
        | (Resource<string, unknown> | ResourceTemplate<string, unknown>)[]
        | Promise<
            (Resource<string, unknown> | ResourceTemplate<string, unknown>)[]
          >);

  /**
   * Agent skills served via the MCP Skills extension
   * (`io.modelcontextprotocol/skills`, SEP-2640). Declares the extension,
   * wires `skills/list` and `skills/get`, and serves `skill://` files through
   * `resources/read`.
   */
  skills?: SkillsServerConfig;

  /**
   * Tools to be served by the server. These can be defined as a static object
   * or as a function that dynamically returns the object synchronously or
   * asynchronously.
   *
   * If defined as a function, the function will be called whenever the client
   * asks for the list of tools or invokes a tool. This allows for dynamic tools
   * that can change after the server has started.
   */
  tools?:
    | Record<string, Tool<z.ZodObject<any>, z.ZodObject<any>, Fact>>
    | ((
        ctx?: ServerContext
      ) =>
        | Record<string, Tool<z.ZodObject<any>, z.ZodObject<any>, Fact>>
        | Promise<
            Record<string, Tool<z.ZodObject<any>, z.ZodObject<any>, Fact>>
          >);

  /**
   * Multi-round-trip `requestState` integrity hook (protocol revision
   * 2026-07-28), passed straight through to the underlying SDK `Server`.
   *
   * Configure this with `createRequestStateCodec`'s `verify` to
   * authenticate `requestState` a tool mints via `inputRequired(...)`.
   * Leaving it unset keeps the SDK's passthrough behavior.
   */
  requestState?: {
    verify?: (state: string, ctx: ServerContext) => unknown | Promise<unknown>;
  };

  /**
   * Extensions to declare in `capabilities.extensions`, keyed by extension ID
   * (for example MCP Apps' `io.modelcontextprotocol/ui`).
   */
  extensions?: ServerCapabilities['extensions'];

  /** Optional per-request observer; see ObservedMethod for covered handlers. */
  observer?: RequestObserver<Bucket, Fact>;
  classifyTool?: (name: string) => Bucket | 'other';
};

/**
 * Creates an MCP server with the given options.
 *
 * Simplifies the process of creating an MCP server by providing a high-level
 * API for defining resources and tools.
 */
export function createMcpServer<Bucket extends string = never, Fact = never>(
  options: McpServerOptions<Bucket, Fact>
) {
  const capabilities: ServerCapabilities = {};

  if (options.resources || options.skills) {
    capabilities.resources = {};
  }

  if (options.tools) {
    capabilities.tools = {};
  }

  if (options.extensions || options.skills) {
    capabilities.extensions = {
      ...(options.skills && { [SKILLS_EXTENSION_ID]: {} }),
      ...options.extensions,
    };
  }

  const server = new Server(
    {
      name: options.name,
      title: options.title,
      version: options.version,
    },
    {
      capabilities,
      instructions: options.instructions,
      requestState: options.requestState,
    }
  );

  const isModernProtocol = () =>
    (server.getNegotiatedProtocolVersion() ?? '') >= '2026-07-28';

  // 2026-07-28 clients get JSON-RPC errors; older ones keep the result envelope.
  const resourceNotFound = () =>
    isModernProtocol()
      ? new ProtocolError(ProtocolErrorCode.InvalidParams, 'resource not found')
      : new Error('resource not found');

  async function getResources(ctx?: ServerContext) {
    return typeof options.resources === 'function'
      ? await options.resources(ctx)
      : (options.resources ?? []);
  }

  async function getTools(ctx?: ServerContext) {
    if (!options.tools) {
      throw new Error('tools not available');
    }

    return typeof options.tools === 'function'
      ? await options.tools(ctx)
      : options.tools;
  }

  async function observed<Result extends object>(
    method: Exclude<ObservedMethod, 'tools/call'>,
    run: () => Promise<Result>
  ): Promise<Result> {
    const scope = beginObservation(options.observer, { method });
    let outcome: ObservationEnd['result'] = 'handler_error';
    try {
      const result = await run();
      outcome =
        'isError' in result && result.isError === true
          ? 'tool_error'
          : 'completed';
      return result;
    } finally {
      scope?.end(outcome);
    }
  }

  server.oninitialized = async () => {
    const clientInfo = server.getClientVersion();
    const clientCapabilities = server.getClientCapabilities();

    if (!clientInfo) {
      throw new Error('client info not available after initialization');
    }

    if (!clientCapabilities) {
      throw new Error('client capabilities not available after initialization');
    }

    const initData: InitData = {
      clientInfo,
      clientCapabilities,
    };

    await options.onInitialize?.(initData);
  };

  if (options.resources || options.skills) {
    server.setRequestHandler(
      'resources/list',
      (_request, ctx): Promise<ListResourcesResult> =>
        observed('resources/list', async () => {
          const allResources = await getResources(ctx);
          return {
            resources: allResources
              .filter((resource) => 'uri' in resource)
              .map(({ uri, name, description, mimeType, _meta }) => {
                return {
                  uri,
                  name,
                  description,
                  mimeType,
                  _meta,
                };
              }),
          };
        })
    );

    server.setRequestHandler(
      'resources/templates/list',
      (_request, ctx): Promise<ListResourceTemplatesResult> =>
        observed('resources/templates/list', async () => {
          const allResources = await getResources(ctx);
          return {
            resourceTemplates: allResources
              .filter((resource) => 'uriTemplate' in resource)
              .map(({ uriTemplate, name, description, mimeType, _meta }) => {
                return {
                  uriTemplate,
                  name,
                  description,
                  mimeType,
                  _meta,
                };
              }),
          };
        })
    );

    server.setRequestHandler(
      'resources/read',
      (request, ctx): Promise<ReadResourceResult> =>
        observed('resources/read', async () => {
          try {
            const { uri } = request.params;

            if (options.skills && uri.startsWith('skill://')) {
              const contents = await options.skills.read(uri);
              if (!contents) {
                throw resourceNotFound();
              }
              return { contents: [contents] };
            }

            const allResources = await getResources(ctx);

            const resources = allResources.filter(
              (resource) => 'uri' in resource
            );
            const resource = resources.find((resource) =>
              compareUris(resource.uri, uri)
            );

            if (resource) {
              const result = await resource.read(
                uri as `${string}://${string}`
              );

              const contents = Array.isArray(result) ? result : [result];

              return {
                contents,
              };
            }

            const resourceTemplates = allResources.filter(
              (resource) => 'uriTemplate' in resource
            );
            const resourceTemplateUris = resourceTemplates.map(
              ({ uriTemplate }) => assertValidUri(uriTemplate)
            );

            const templateMatch = matchUriTemplate(uri, resourceTemplateUris);

            if (!templateMatch) {
              throw resourceNotFound();
            }

            const resourceTemplate = resourceTemplates.find(
              (r) => r.uriTemplate === templateMatch.uri
            );

            if (!resourceTemplate) {
              throw resourceNotFound();
            }

            const result = await resourceTemplate.read(
              uri as `${string}://${string}`,
              templateMatch.params
            );

            const contents = Array.isArray(result) ? result : [result];

            return {
              contents,
            };
          } catch (error) {
            if (isModernProtocol()) {
              throw error;
            }

            // Preserve the existing resource error payload despite the SDK result type.
            return {
              isError: true,
              content: [
                {
                  type: 'text',
                  text: JSON.stringify({ error: enumerateError(error) }),
                },
              ],
            } as unknown as ReadResourceResult;
          }
        })
    );
  }

  if (options.skills) {
    const { list } = options.skills;

    const listCatalog = async () => {
      const { skills, ...cacheFields } = await list();
      return { skills, cacheFields: isModernProtocol() ? cacheFields : {} };
    };

    server.setRequestHandler(
      SKILLS_LIST_METHOD,
      { params: ListSkillsRequestParamsSchema },
      async () => {
        const { skills, cacheFields } = await listCatalog();
        return { skills, ...cacheFields };
      }
    );

    server.setRequestHandler(
      SKILLS_GET_METHOD,
      { params: GetSkillRequestParamsSchema },
      async ({ uri }) => {
        const { skills, cacheFields } = await listCatalog();
        const skill = skills.find((entry) => entry.uri === uri);
        if (!skill) {
          throw new ProtocolError(
            ProtocolErrorCode.InvalidParams,
            `Unknown skill URI: ${uri}`
          );
        }
        return { skill, ...cacheFields };
      }
    );
  }

  if (options.tools) {
    server.setRequestHandler(
      'tools/list',
      (_request, ctx): Promise<ListToolsResult> =>
        observed('tools/list', async () => {
          const tools = await getTools(ctx);

          return {
            tools: await Promise.all(
              Object.entries(tools)
                .filter(([, tool]) => !tool.hidden)
                .map(
                  async ([
                    name,
                    { description, annotations, parameters, _meta },
                  ]) => {
                    const inputSchema = z.toJSONSchema(parameters, {
                      target: 'draft-7',
                    });

                    return {
                      name,
                      description:
                        typeof description === 'function'
                          ? await description()
                          : description,
                      annotations,
                      // Casting the same as the SDK does:
                      // https://github.com/modelcontextprotocol/typescript-sdk/blob/fb07af810b51003c338dc4885a9e42f54519f9af/src/server/mcp.ts#L154
                      inputSchema: inputSchema as McpTool['inputSchema'],
                      _meta,
                    };
                  }
                )
            ),
          } satisfies ListToolsResult;
        })
    );

    server.setRequestHandler('tools/call', async (request, ctx) => {
      const toolName = request.params.name;
      let tool: Bucket | 'other' = 'other';
      if (options.observer) {
        try {
          tool = options.classifyTool?.(toolName) ?? 'other';
        } catch {}
      }
      const scope = beginObservation(options.observer, {
        method: 'tools/call',
        tool,
      });
      let outcome: ObservationEnd['result'] = 'handler_error';

      const reportToolCall = (details: ToolCallDetails) => {
        try {
          options.onToolCall?.(details);
        } catch (error) {
          // Don't fail the tool call if the callback fails
          console.error('Failed to run tool callback', error);
        }
      };

      try {
        const tools = await getTools(ctx);
        const rawArgs = request.params.arguments ?? {};
        const tool = tools[toolName];

        // The client still sees the original error; the hook gets a caller error.
        if (!tool) {
          reportToolCall({
            name: toolName,
            arguments: rawArgs,
            success: false,
            error: new ToolCallerError('tool not found'),
          });
          throw new Error('tool not found');
        }

        const parsed = tool.parameters.strict().safeParse(rawArgs);
        if (!parsed.success) {
          reportToolCall({
            name: toolName,
            arguments: rawArgs,
            annotations: tool.annotations,
            success: false,
            error: new ToolCallerError(parsed.error.message, {
              cause: parsed.error,
            }),
          });
          throw parsed.error;
        }
        const args = parsed.data;

        const executeWithCallback = async (
          tool: Tool<z.ZodObject<any>, z.ZodObject<any>, Fact>
        ) => {
          // Wrap success or error in a result value
          const res = await tool
            .execute(args, ctx, scope?.tool)
            .then((data: unknown) => ({ success: true as const, data }))
            .catch((error) => ({ success: false as const, error }));

          reportToolCall({
            name: toolName,
            arguments: args,
            annotations: tool.annotations,
            ...res,
          });

          // Unwrap result
          if (!res.success) {
            throw res.error;
          }
          return res.data;
        };

        const result = await executeWithCallback(tool);

        // An InputRequiredResult is already shaped for the wire.
        if (isInputRequiredResult(result)) {
          outcome = 'input_required';
          return result;
        }

        // A direct CallToolResult is already shaped for the wire; pass it
        // through instead of JSON-wrapping it.
        if (isCallToolResult(result)) {
          outcome = result.isError
            ? 'tool_error'
            : (scope?.outcome() ?? 'completed');
          return tool.resultMeta
            ? { ...result, _meta: { ...tool.resultMeta, ...result._meta } }
            : result;
        }

        const content =
          result != null
            ? [{ type: 'text' as const, text: JSON.stringify(result) }]
            : [];

        outcome = scope?.outcome() ?? 'completed';
        return tool.resultMeta
          ? { content, _meta: tool.resultMeta }
          : { content };
      } catch (error) {
        const result = {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify({ error: enumerateError(error) }),
            },
          ],
        } satisfies CallToolResult;
        outcome = 'tool_error';
        return result;
      } finally {
        scope?.end(outcome);
      }
    });
  }

  return server;
}

function isInputRequiredResult(value: unknown): value is InputRequiredResult {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as { resultType?: unknown }).resultType === 'input_required'
  );
}

function enumerateError(error: unknown) {
  if (!error) {
    return error;
  }

  if (typeof error !== 'object') {
    return error;
  }

  const newError: Record<string, unknown> = {};

  const errorProps = ['name', 'message'] as const;

  for (const prop of errorProps) {
    if (prop in error) {
      newError[prop] = (error as Record<string, unknown>)[prop];
    }
  }

  // Only a caller error's own code: other errors' `code` fields (Node,
  // Postgres) are internal and were never part of the result.
  if (isToolCallerError(error) && error.code !== undefined) {
    newError.code = error.code;
  }

  return newError;
}
