import { listMcpToolsBoundedV2 } from "@ai-sdk/harness/utils";
import type { JSONSchema7 } from "@ai-sdk/provider";
import { jsonSchema, type Tool, type ToolResultOutput, type ToolSet } from "@ai-sdk/provider-utils";
import type { Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { HarnessToolApproval } from "./harness-v2-session.js";
import { coreMcpServerKey, harnessImageResultSchema } from "@linksense/shared";
import { z } from "zod";

export type CoreMcpServer = {
  command: string;
  args: string[];
  env: Record<string, string>;
};

// Human-blocking core tools (forms and confirmations) live until the turn's
// cancellation signal ends them. Keep MCP's numeric timeout within 32 bits.
const coreToolTimeoutMs = 24 * 24 * 60 * 60 * 1000;

export type HarnessMcpServer = (
  | { command: string; args: string[]; env: Record<string, string>; cwd?: string }
  | { url: string; headers?: Record<string, string> }
) & { enabledTools?: string[]; disabledTools?: string[] };

const imageContent = harnessImageResultSchema.omit({ file_id: true }).extend({ type: z.literal("image") });
const toolResultSchema = z.looseObject({
  content: z.array(z.unknown()),
  isError: z.boolean().optional(),
});

const mcpImageSchema = z.object({
  type: z.literal("image"),
  mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/iu),
  data: z.string().min(1),
});
const mcpTextSchema = z.object({ type: z.literal("text"), text: z.string() });

export function listMcpTools(client: Client, serverName: string, signal: AbortSignal): Promise<McpTool[]> {
  return listMcpToolsBoundedV2({
    serverName, abortSignal: signal,
    async listPage({ cursor }) {
      const { tools, nextCursor } = await client.listTools(cursor ? { cursor } : undefined, { signal });
      return { tools, nextCursor: nextCursor ?? null };
    },
  });
}

export async function connectCoreMcpTools(options: {
  sessionId: string;
  workspace: string;
  server: CoreMcpServer;
  signal: AbortSignal;
}): Promise<{ tools: ToolSet; close(): Promise<void> }> {
  return connectHarnessMcpTools({ ...options, name: coreMcpServerKey });
}

export async function connectHarnessMcpTools(options: {
  name: string;
  sessionId: string;
  workspace: string;
  server: HarnessMcpServer;
  signal: AbortSignal;
  approve?: (tool: HarnessToolApproval, signal: AbortSignal) => Promise<boolean>;
}): Promise<{ tools: ToolSet; close(): Promise<void> }> {
  const { server, signal } = options;
  signal.throwIfAborted();
  const transport = "url" in server
    ? new StreamableHTTPClientTransport(new URL(server.url), {
      requestInit: { ...(server.headers && { headers: server.headers }), redirect: "error" },
    })
    : new StdioClientTransport({
      command: server.command,
      args: server.args,
      env: server.env,
      cwd: server.cwd ?? options.workspace,
      stderr: "ignore",
    });
  const client = new Client(
    { name: `linksense-harness-${options.sessionId}`, version: "0.0.0" },
    { capabilities: {} },
  );
  let closePromise: Promise<void> | undefined;
  let onAbort: (() => void) | undefined;
  const close = () => {
    closePromise ??= (async () => {
      if (onAbort !== undefined) {
        options.signal.removeEventListener("abort", onAbort);
      }
      await client.close().catch(() => undefined);
    })();
    return closePromise;
  };
  onAbort = () => {
    void close();
  };
  options.signal.addEventListener("abort", onAbort, { once: true });
  try {
    await client.connect(transport, { signal, timeout: 10_000 });
    signal.throwIfAborted();
    const listed = await listMcpTools(client, options.name, AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
    const tools: ToolSet = {};
    for (const definition of listed) {
      if (server.enabledTools && !server.enabledTools.includes(definition.name)) continue;
      if (server.disabledTools?.includes(definition.name)) continue;
      const toolName = `mcp__${options.name}__${definition.name}`;
      const mcpTool: Tool<
        Record<string, unknown>,
        z.infer<typeof toolResultSchema>
      > = {
        type: "function",
        ...(definition.description === undefined
          ? {}
          : { description: definition.description }),
        inputSchema: jsonSchema<Record<string, unknown>>(
          definition.inputSchema as JSONSchema7,
        ),
        ...(options.name === coreMcpServerKey && definition.name === "view_image" ? {
          toModelOutput: ({ output }) => {
            const image = imageContent.parse(output.content.find(part => imageContent.safeParse(part).success));
            return { type: "content", value: [
              { type: "file", mediaType: image.mimeType, data: { type: "data", data: image.data } },
            ] };
          },
        } : options.approve ? {
          toModelOutput: ({ output }: { output: z.infer<typeof toolResultSchema> }): ToolResultOutput => ({
            type: "content",
            value: output.content.map((content) => {
              const image = mcpImageSchema.safeParse(content);
              if (image.success) return {
                type: "file", mediaType: image.data.mimeType, data: { type: "data", data: image.data.data },
              };
              const text = mcpTextSchema.safeParse(content);
              return { type: "text", text: text.success ? text.data.text : JSON.stringify(content) };
            }),
          }),
        } : {}),
        execute: async (input, { abortSignal, toolCallId }) => {
          if (input === null || Array.isArray(input)) {
            throw new Error("LinkSense core tool input must be an object");
          }
          const callSignal = abortSignal === undefined ? signal : AbortSignal.any([signal, abortSignal]);
          if (options.approve && !await options.approve({ toolName, toolCallId, input }, callSignal)) {
            throw new Error("Tool use was declined");
          }
          const rawResult = await client.callTool(
            { name: definition.name, arguments: input },
            undefined,
            {
              timeout: coreToolTimeoutMs,
              signal: callSignal,
            },
          );
          const result = toolResultSchema.parse(rawResult);
          if (result.isError) {
            const text = result.content
              .flatMap((item) => {
                if (
                  typeof item !== "object" ||
                  item === null ||
                  !("type" in item) ||
                  item.type !== "text" ||
                  !("text" in item) ||
                  typeof item.text !== "string"
                ) {
                  return [];
                }
                return [item.text];
              })
              .join("\n")
              .trim();
            throw new Error(text || "LinkSense core tool failed");
          }
          return result;
        },
      };
      tools[toolName] = mcpTool;
    }
    return { tools, close };
  } catch (error) {
    options.signal.removeEventListener("abort", onAbort);
    await close();
    throw error;
  }
}
