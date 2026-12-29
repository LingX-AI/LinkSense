import type { JSONSchema7 } from "@ai-sdk/provider";
import { jsonSchema, type Tool, type ToolSet } from "@ai-sdk/provider-utils";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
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

const imageContent = harnessImageResultSchema.omit({ file_id: true }).extend({ type: z.literal("image") });
const toolResultSchema = z.looseObject({
  content: z.array(z.unknown()),
  isError: z.boolean().optional(),
});

export async function connectCoreMcpTools(options: {
  sessionId: string;
  workspace: string;
  server: CoreMcpServer;
  signal: AbortSignal;
}): Promise<{ tools: ToolSet; close(): Promise<void> }> {
  const transport = new StdioClientTransport({
    command: options.server.command,
    args: options.server.args,
    env: options.server.env,
    cwd: options.workspace,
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
    await client.connect(transport);
    options.signal.throwIfAborted();
    const listed = await client.listTools(undefined, {
      signal: options.signal,
    });
    const tools: ToolSet = {};
    for (const definition of listed.tools) {
      const toolName = `mcp__${coreMcpServerKey}__${definition.name}`;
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
        ...(definition.name === "view_image" ? {
          toModelOutput: ({ output }) => {
            const image = imageContent.parse(output.content.find(part => imageContent.safeParse(part).success));
            return { type: "content", value: [
              { type: "file", mediaType: image.mimeType, data: { type: "data", data: image.data } },
            ] };
          },
        } : {}),
        execute: async (input, { abortSignal }) => {
          if (input === null || Array.isArray(input)) {
            throw new Error("LinkSense core tool input must be an object");
          }
          const rawResult = await client.callTool(
            { name: definition.name, arguments: input },
            undefined,
            {
              timeout: coreToolTimeoutMs,
              ...(abortSignal === undefined ? {} : { signal: abortSignal }),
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
