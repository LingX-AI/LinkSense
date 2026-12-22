import { coreMcpServerKey, runnerNativeIdSchema } from "@linksense/shared"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"
import {
  CallToolRequestSchema,
  ErrorCode,
  ListToolsRequestSchema,
  McpError,
} from "@modelcontextprotocol/sdk/types.js"

import {
  CoreMcpToolUnavailableError,
  createCoreMcpRegistry,
} from "./core-service-registry.js"

const harnessProfile = process.env.LINKSENSE_CORE_TOOL_PROFILE === "harness"
// Codex keeps the MCP form in default mode: custom models do not always get
// Codex's native request_user_input tool, while plan stays form-free.
const allowUserForm = process.env.LINKSENSE_CORE_TOOL_ALLOW_USER_FORM === "1"
const unavailableToolNames = harnessProfile && !allowUserForm ? ["request_user_form"] : []
const registry = createCoreMcpRegistry({ unavailableToolNames })
// The Codex thread needs both modes' declarations, but only the active registry handles calls.
const tools = harnessProfile && registry.mode === "plan" && process.env.LINKSENSE_CORE_TOOL_CATALOG === "default"
  ? createCoreMcpRegistry({
      mode: "default",
      environment: { ...process.env, LINKSENSE_COLLABORATION_MODE: "default" },
      unavailableToolNames,
    }).tools
  : registry.tools
const server = new Server(
  { name: coreMcpServerKey, version: "0.1.0" },
  {
    capabilities: { tools: {} },
    ...(registry.instructions ? { instructions: registry.instructions } : {}),
  },
)

server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [...tools],
}))

server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
  try {
    const callId = runnerNativeIdSchema.safeParse(request.params._meta?.callId)
    return await registry.callTool({
      toolName: request.params.name,
      argumentsValue: request.params.arguments,
      ...(callId.success ? { nativeCallId: callId.data } : {}),
      signal: extra.signal,
    })
  } catch (error) {
    if (error instanceof CoreMcpToolUnavailableError) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Core MCP tool is unavailable: ${error.toolName}`,
      )
    }
    throw error
  }
})

await server.connect(new StdioServerTransport())
