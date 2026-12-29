import { coreMcpServerKey, runnerNativeIdSchema } from "@linksense/shared"
import { Server } from "@modelcontextprotocol/sdk/server/index.js"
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

export function createCoreServiceServer(
  environment: NodeJS.ProcessEnv,
  options: { workspaceRoot: string; includeDefaultCatalog?: boolean },
): Server {
  const harnessProfile = environment.LINKSENSE_CORE_TOOL_PROFILE === "harness"
  const unavailableToolNames = environment.LINKSENSE_AUTOMATION_EXECUTION === "true" ? ["request_user_form"] : []
  const { workspaceRoot } = options
  const registry = createCoreMcpRegistry({ environment, workspaceRoot, unavailableToolNames })
  // The Codex thread needs both modes' declarations, but only the active
  // registry handles calls. HTTP durable transports can opt into the same
  // catalog explicitly instead of reading process-wide environment.
  const includeCatalog = options.includeDefaultCatalog ??
    (harnessProfile && environment.LINKSENSE_CORE_TOOL_CATALOG === "default")
  const tools = includeCatalog && registry.mode === "plan"
    ? createCoreMcpRegistry({
        mode: "default",
        workspaceRoot,
        environment: { ...environment, LINKSENSE_COLLABORATION_MODE: "default" },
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

  return server
}