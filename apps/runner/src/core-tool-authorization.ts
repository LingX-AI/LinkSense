import { randomBytes, timingSafeEqual } from "node:crypto";
import { isWindowsHostDevelopment, type LinkSenseEdition } from "@linksense/shared";

/**
 * The per-service credentials one active turn holds for LinkSense's core MCP
 * tools. A turn issues random tokens when it starts and they stop working as
 * soon as the turn ends, so a tool call is always bound to one live turn.
 */
export const coreToolServices = [
  "fileService",
  "imageGeneration",
  "knowledge",
  "skillCreator",
  "skillManagement",
  "interactiveForm",
  "currentUser",
  "webSearch",
  "automation",
  "webSite",
  "connection",
] as const;

export type CoreToolService = (typeof coreToolServices)[number];

export type CoreToolTokens = Record<CoreToolService, string>;

/**
 * A live turn as the core MCP tool services see it. Codex and the Pi/DSH
 * runtimes each provide this from their own turn state.
 */
export type AuthorizedCoreToolTurn = {
  /** The LinkSense turn that owns every tool result. */
  readonly turnId: string;
  readonly runtimeGeneration: string;
  /**
   * The harness-native turn id, when the runtime has one. Codex identifies
   * its turns this way; Pi and DSH have no native turn id.
   */
  readonly nativeTurnId: string | null;
  /**
   * Plan mode keeps read access but refuses tools that change user data, run
   * side effects, or leave the workspace.
   */
  readonly collaborationMode: "default" | "plan";
  readonly organizationMemoryEnabled?: boolean;
};

export type CoreToolTurnAuthorizer = {
  /**
   * Resolve the turn a tool request belongs to. Returns null when the turn is
   * not active, is already finishing, or the token does not match the service.
   */
  authorizeCoreToolTurn(
    conversationId: string,
    service: CoreToolService,
    token: string,
  ): AuthorizedCoreToolTurn | null;

  /**
   * The LinkSense turn ids that currently run in default mode, without a
   * token. Used to re-check that a turn is still live after work started,
   * for example while streaming a document download.
   */
  activeDefaultCoreToolTurnIds(conversationId: string): ReadonlySet<string>;
};

/** Constant-time comparison for per-turn tool tokens. */
export function coreToolTokenMatches(expected: string, presented: string): boolean {
  const left = Buffer.from(expected);
  const right = Buffer.from(presented);
  return left.length === right.length && timingSafeEqual(left, right);
}

/** Issue one independent random token per core tool service. */
export function issueCoreToolTokens(): CoreToolTokens {
  return Object.fromEntries(
    coreToolServices.map((service) => [service, randomToken()]),
  ) as CoreToolTokens;
}

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

export type CoreToolEndpoints = {
  fileService: string;
  imageGeneration: string;
  knowledge: string;
  skillCreator: string;
  skillManagement: string;
  interactiveForm: string;
  currentUser: string;
  webSearch: string;
  automation: string;
  webSite: string;
  connection: string;
  applicationBuilder: string;
};

/**
 * Build the Runner endpoints one conversation's core tools call. Each service
 * derives the owning conversation from its own path and checks the token that
 * this conversation's active turn issued.
 */
export function coreToolEndpoints(input: {
  conversationId: string;
  /** The Runner origin that serves every core tool route. */
  runnerOrigin: string;
  /** Optional per-service origins for split deployments and tests. */
  overrides?: Partial<CoreToolEndpoints>;
}): CoreToolEndpoints {
  const { runnerOrigin, conversationId } = input;
  return {
    fileService: `${runnerOrigin}/mcp-file-service/${conversationId}/register-artifact`,
    imageGeneration: `${runnerOrigin}/mcp-image-generation/${conversationId}/generate`,
    knowledge: `${runnerOrigin}/mcp-knowledge-service/${conversationId}/search`,
    skillCreator: `${runnerOrigin}/mcp-skill-creator/${conversationId}`,
    skillManagement: `${runnerOrigin}/mcp-skills/${conversationId}/execute`,
    interactiveForm: `${runnerOrigin}/mcp-interactive-form/${conversationId}/request`,
    currentUser: `${runnerOrigin}/mcp-current-user/${conversationId}`,
    webSearch: `${runnerOrigin}/mcp-web-search/${conversationId}/search`,
    automation: `${runnerOrigin}/mcp-automations/${conversationId}/execute`,
    webSite: `${runnerOrigin}/mcp-web-sites/${conversationId}/execute`,
    connection: `${runnerOrigin}/mcp-connections/${conversationId}/execute`,
    applicationBuilder: `${runnerOrigin}/mcp-application-builder/${conversationId}`,
    ...input.overrides,
  };
}

/**
 * The environment the core MCP server reads. It names the conversation's
 * endpoints and carries the tokens its active turn issued.
 */
export function coreToolEnvironment(input: {
  conversationId: string;
  collaborationMode: "default" | "plan";
  edition?: LinkSenseEdition;
  organizationMemoryEnabled?: boolean;
  endpoints: CoreToolEndpoints;
  tokens: CoreToolTokens;
  knowledgeSearchTimeoutMs: number;
}): Record<string, string> {
  const { conversationId, collaborationMode, endpoints, tokens } = input;
  return {
    // The stdio server needs the same filesystem policy as the Worker.
    ...(isWindowsHostDevelopment() ? { NODE_ENV: "development", LINKSENSE_WORKER_PROVIDER: "local-process" } : {}),
    LINKSENSE_COLLABORATION_MODE: collaborationMode,
    LINKSENSE_EDITION: input.edition ?? "full",
    LINKSENSE_ORGANIZATION_MEMORY_ENABLED: String(input.organizationMemoryEnabled === true),
    LINKSENSE_CONVERSATION_ID: conversationId,
    LINKSENSE_FILE_SERVICE_ENDPOINT: endpoints.fileService,
    LINKSENSE_FILE_SERVICE_TOKEN: tokens.fileService,
    LINKSENSE_IMAGE_GENERATION_ENDPOINT: endpoints.imageGeneration,
    LINKSENSE_IMAGE_GENERATION_TOKEN: tokens.imageGeneration,
    LINKSENSE_KNOWLEDGE_SEARCH_ENDPOINT: endpoints.knowledge,
    LINKSENSE_KNOWLEDGE_SEARCH_TIMEOUT_MS: String(input.knowledgeSearchTimeoutMs),
    LINKSENSE_KNOWLEDGE_SERVICE_TOKEN: tokens.knowledge,
    LINKSENSE_SKILL_CREATOR_ENDPOINT: endpoints.skillCreator,
    LINKSENSE_SKILL_CREATOR_TOKEN: tokens.skillCreator,
    LINKSENSE_SKILL_MANAGEMENT_ENDPOINT: endpoints.skillManagement,
    LINKSENSE_SKILL_MANAGEMENT_TOKEN: tokens.skillManagement,
    LINKSENSE_FORM_SERVICE_ENDPOINT: endpoints.interactiveForm,
    LINKSENSE_FORM_SERVICE_TOKEN: tokens.interactiveForm,
    LINKSENSE_CURRENT_USER_ENDPOINT: `${endpoints.currentUser}/info`,
    LINKSENSE_CURRENT_USER_TOKEN: tokens.currentUser,
    LINKSENSE_CONVERSATION_REFERENCES_ENDPOINT: `${endpoints.currentUser}/referenced-conversation`,
    LINKSENSE_AUTOMATION_STOP_ENDPOINT: `${endpoints.currentUser}/stop-monitor`,
    LINKSENSE_WEB_SEARCH_ENDPOINT: endpoints.webSearch,
    LINKSENSE_WEB_SEARCH_TOKEN: tokens.webSearch,
    LINKSENSE_AUTOMATION_ENDPOINT: endpoints.automation,
    LINKSENSE_AUTOMATION_TOKEN: tokens.automation,
    LINKSENSE_WEB_SITE_ENDPOINT: endpoints.webSite,
    LINKSENSE_WEB_SITE_TOKEN: tokens.webSite,
    LINKSENSE_CONNECTION_ENDPOINT: endpoints.connection,
    LINKSENSE_CONNECTION_TOKEN: tokens.connection,
    LINKSENSE_APPLICATION_BUILDER_ENDPOINT: endpoints.applicationBuilder,
    LINKSENSE_APPLICATION_BUILDER_TOKEN: tokens.skillCreator,
  };
}

