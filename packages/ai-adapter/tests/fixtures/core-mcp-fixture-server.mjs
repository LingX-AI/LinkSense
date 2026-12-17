// A minimal LinkSense-style core MCP stdio server for runtime smoke fixtures.
// It proves the session's native MCP support delivers the business tool to the
// model and returns its result, without LinkSense services or credentials.
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";

const marker = process.env.LINKSENSE_FIXTURE_MARKER ?? "fixture-marker";
const server = new Server(
  { name: "linksense_core", version: "0.1.0" },
  { capabilities: { tools: {} } },
);
server.setRequestHandler(ListToolsRequestSchema, async () => ({
  tools: [{
    name: "fixture_core_tool",
    description: "Return the fixture marker for the current task.",
    inputSchema: {
      type: "object",
      // Same argument shape as DSH apply_patch. ACP must preserve the MCP name.
      properties: { input: { type: "string" } },
      required: ["input"],
      additionalProperties: false,
    },
  }],
}));
server.setRequestHandler(CallToolRequestSchema, async (request) => ({
  content: [{
    type: "text",
    text: JSON.stringify({ marker, input: request.params.arguments?.input ?? null }),
  }],
  isError: false,
}));
await server.connect(new StdioServerTransport());
