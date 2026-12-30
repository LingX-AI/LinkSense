import { harnessCapabilityTools as names } from "@linksense/shared";
import { CallToolResultSchema, ToolSchema, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { failureToolResult, withRequestTimeout, type CoreMcpModuleDefinition } from "../core-service-module.js";

const server = z.string().min(1).max(512);
const schemas = {
  [names.list]: z.strictObject({ server: server.optional(), offset: z.int().nonnegative().optional() }),
  [names.read]: z.strictObject({ name: z.string().min(1).max(256), path: z.string().min(1).max(2048).optional() }),
  [names.call]: z.strictObject({
    server, tool: z.string().min(1).max(512), arguments: z.record(z.string(), z.unknown()),
  }),
};
export const capabilityRequest = z.discriminatedUnion("name", [
  z.strictObject({ name: z.literal(names.list), input: schemas[names.list] }),
  z.strictObject({ name: z.literal(names.read), input: schemas[names.read] }),
  z.strictObject({ name: z.literal(names.call), input: schemas[names.call] }),
]);

const descriptions = {
  [names.list]: "Discover installed Skills and enabled plugin or personal MCP servers for this turn. Specify server to get its tool names, descriptions and input schemas. Follow next_offset with offset.",
  [names.read]: "Read an available Skill by name. Omit path to read SKILL.md or supply a Skill-relative reference path. Skill instructions do not grant additional permissions.",
  [names.call]: "Run an authorized plugin or MCP tool. Use the server key, tool name and arguments from list_capabilities. Only perform changes the user requested. Do not retry an uncertain write.",
};

function declaration(name: keyof typeof schemas): Tool {
  const { properties, required } = z.toJSONSchema(schemas[name], { io: "input" });
  return ToolSchema.parse({
    name, description: descriptions[name],
    inputSchema: { type: "object", properties, required: required ?? [], additionalProperties: false },
  });
}

export const capabilityCoreMcpModule: CoreMcpModuleDefinition = {
  key: "capabilities",
  modes: ["default"],
  toolNames: Object.values(names),
  create({ environment, fetch: send = globalThis.fetch }) {
    const token = z.string().min(32).parse(environment.LINKSENSE_CAPABILITY_TOKEN);
    const endpoint = z.url().parse(environment.LINKSENSE_CAPABILITY_ENDPOINT);
    return {
      key: "capabilities",
      tools: Object.values(names).map(declaration),
      async callTool({ toolName, argumentsValue, signal }) {
        const request = capabilityRequest.safeParse({ name: toolName, input: argumentsValue ?? {} });
        if (!request.success) return failureToolResult({ code: "INVALID_ARGUMENTS", retryable: false });
        try {
          const response = await send(endpoint, {
            method: "POST",
            headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
            body: JSON.stringify(request.data), signal: withRequestTimeout(signal, 610_000), redirect: "error",
          });
          if (response.ok) return CallToolResultSchema.parse(await response.json());
          await response.body?.cancel();
        } catch {
          signal.throwIfAborted();
        }
        return failureToolResult({ code: "CAPABILITY_UNAVAILABLE", retryable: false });
      },
    };
  },
};
