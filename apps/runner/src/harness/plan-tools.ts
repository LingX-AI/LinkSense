import { coreMcpServerKey } from "@linksense/shared";

import type { CoreToolService } from "../core-tool-authorization.js";
import type { CoreMcpModuleDefinition } from "../mcp/core-service-module.js";
import { conversationReferenceCoreMcpModule } from "../mcp/core-services/conversation-reference-service.js";
import { currentUserCoreMcpModule } from "../mcp/core-services/current-user-service.js";
import { knowledgeCoreMcpModule } from "../mcp/core-services/knowledge-service.js";
import { organizationMemoryReadCoreMcpModule } from "../mcp/core-services/organization-memory-service.js";
import { webSearchCoreMcpModule } from "../mcp/core-services/web-search-service.js";

// These modules have no write actions. Do not instantiate other services (some
// require write credentials even during initialization) in the planning child.
export const harnessPlanModules: readonly CoreMcpModuleDefinition[] = [
  conversationReferenceCoreMcpModule, currentUserCoreMcpModule, knowledgeCoreMcpModule, webSearchCoreMcpModule, organizationMemoryReadCoreMcpModule,
];

export const harnessPlanServices: ReadonlySet<CoreToolService> = new Set(["currentUser", "knowledge", "webSearch"]);

const planEnvironment = new Set([
  "LINKSENSE_CONVERSATION_ID", "LINKSENSE_CURRENT_USER_ENDPOINT", "LINKSENSE_CURRENT_USER_TOKEN",
  "LINKSENSE_CONVERSATION_REFERENCES_ENDPOINT", "LINKSENSE_KNOWLEDGE_SEARCH_ENDPOINT",
  "LINKSENSE_KNOWLEDGE_SERVICE_TOKEN", "LINKSENSE_KNOWLEDGE_SEARCH_TIMEOUT_MS",
  "LINKSENSE_WEB_SEARCH_ENDPOINT", "LINKSENSE_WEB_SEARCH_TOKEN",
]);

export function harnessPlanEnvironment(environment: Record<string, string>): Record<string, string> {
  return {
    ...Object.fromEntries(Object.entries(environment).filter(([key]) => planEnvironment.has(key))),
    LINKSENSE_COLLABORATION_MODE: "plan",
  };
}

export const harnessPlanToolNames: ReadonlySet<string> = new Set([
  "read", "grep", "glob", "find", "ls",
  ...harnessPlanModules.flatMap(module => module.toolNames.map(name => `mcp__${coreMcpServerKey}__${name}`)),
]);
