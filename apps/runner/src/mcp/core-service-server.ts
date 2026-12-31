import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js"

import { createCoreServiceServer } from "./core-service-server-factory.js"

const server = createCoreServiceServer(process.env, { workspaceRoot: process.cwd() })
await server.connect(new StdioServerTransport())
