import { realpath } from "node:fs/promises";
import path from "node:path";

import {
  mcpDefaultStartupTimeoutSeconds, mcpDefaultToolTimeoutSeconds, workspaceProviderSchema, type RuntimeMcpServer,
} from "@linksense/shared";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { DEFAULT_INHERITED_ENV_VARS, StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import { CallToolResultSchema, type CallToolResult, type Tool } from "@modelcontextprotocol/sdk/types.js";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/sdk/validation/ajv";
import { z } from "zod";

import { isolatedChildInvocation, type ProcessIdentity } from "../child-process-isolation.js";
import { validateMcpHeader, validateMcpTargetUrl } from "./http-egress-proxy.js";
import {
  decodePersonalStdioDescriptor, encodePersonalStdioDescriptor, normalizePersonalStdioCommand,
  type PersonalStdioDescriptor,
} from "./personal-stdio-launcher.js";

const connectionProvider = z.union([z.literal("microsoft-files"), workspaceProviderSchema]);
export type CapabilityMcpTarget =
  | { kind: "personal"; server: RuntimeMcpServer; workspace: string | null }
  | { kind: "connection"; provider: z.infer<typeof connectionProvider>; workspace: string }
  | { kind: "plugin"; root: string; server: unknown };

type ClientInput = {
  target: CapabilityMcpTarget;
  /** Only this server or plugin's authorized credential sources. */
  environment: Record<string, string>;
  /** The task's managed toolchain, never the supervisor or core-tool environment. */
  runtimeEnvironment: Record<string, string>;
  processIdentity?: ProcessIdentity;
  signal: AbortSignal;
};

export type CapabilityMcpClient = {
  tools: Tool[];
  call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<CallToolResult>;
  close(): Promise<void>;
};

const pluginSource = z.string().regex(/^LINKSENSE_CREDENTIAL_[A-F0-9]{32}$/u);
const staticCredentialEnvironmentName = /authorization|credential|pass(?:word|phrase)|secret|signature|token|api[-_]?key|cookie|session[_-]?id/iu;
const stdioIdentityEnvironmentName = /(?:^|_)(?:user(?:name)?|e?mail|login|account)(?:$|_)/iu;
const environmentName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/u).max(120);
const pluginOptions = z.object({
  enabled: z.literal(true).optional(),
  enabled_tools: z.array(z.string()).optional(),
  disabled_tools: z.array(z.string()).optional(),
  startup_timeout_sec: z.number().positive().max(120).optional(),
  startup_timeout_ms: z.int().positive().max(120_000).optional(),
  tool_timeout_sec: z.number().positive().max(600).default(mcpDefaultToolTimeoutSeconds),
});
const pluginServer = z.union([
  pluginOptions.extend({
    url: z.string().min(1).max(4096),
    command: z.never().optional(),
    bearer_token_env_var: pluginSource.optional(),
    env_http_headers: z.record(z.string(), pluginSource).optional(),
    http_headers: z.record(z.string(), z.string()).optional(),
  }),
  pluginOptions.extend({
    command: z.string().min(1).max(512),
    url: z.never().optional(),
    args: z.array(z.string().max(256 * 1024)).max(128).default([]),
    cwd: z.string().optional(),
    env: z.record(environmentName, z.string()).optional(),
    env_vars: z.array(z.union([
      environmentName,
      z.object({ name: environmentName, source: z.enum(["local", "remote"]).nullish() }),
    ])).max(256).default([]),
  }),
]);

function httpTransport(url: string, headers: Headers, timeout: number): Transport {
  return new StreamableHTTPClientTransport(validateMcpTargetUrl(url), {
    requestInit: { headers },
    reconnectionOptions: {
      maxReconnectionDelay: 500, initialReconnectionDelay: 100, reconnectionDelayGrowFactor: 1, maxRetries: 0,
    },
    fetch: (target, init) => fetch(target, {
      ...init, redirect: "error",
      signal: AbortSignal.any([...(init?.signal ? [init.signal] : []),
        AbortSignal.timeout(init?.method === "DELETE" ? 1000 : timeout)]),
    }),
  });
}

function taskTransport(
  command: string, args: string[], cwd: string, env: Record<string, string>, identity?: ProcessIdentity,
): Transport {
  if (!path.isAbsolute(cwd) || !env.PATH || (!identity && process.getuid?.() === 0)) {
    throw new Error("Missing MCP task isolation");
  }
  return new StdioClientTransport({
    ...isolatedChildInvocation(command, args, identity),
    // The SDK merges host defaults even with an explicit environment.
    env: { ...Object.fromEntries(DEFAULT_INHERITED_ENV_VARS.map(key => [key, ""])), ...env },
    cwd, stderr: "ignore",
  });
}

async function prepare(input: ClientInput, secrets: Set<string>) {
  const { target, environment, runtimeEnvironment } = input;
  function credential(source: string, identityMetadata = false): string {
    const value = environment[source];
    if (value === undefined || !Object.hasOwn(environment, source)) throw new Error("Missing credential");
    if (value && !identityMetadata) secrets.add(value);
    return value;
  }
  if (target.kind === "connection") {
    // Keep the official service token away from user-controlled PATH entries and Node hooks.
    const bin = runtimeEnvironment.LINKSENSE_RUNTIME_TOOL_BIN;
    if (!bin || !path.isAbsolute(bin)) throw new Error("Missing connector runtime");
    const env = {
      PATH: [path.dirname(process.execPath), bin].join(path.delimiter),
      LINKSENSE_CONNECTION_ENDPOINT: validateMcpTargetUrl(environment.LINKSENSE_CONNECTION_ENDPOINT ?? "").href,
      LINKSENSE_CONNECTION_TOKEN: z.string().min(32).parse(credential("LINKSENSE_CONNECTION_TOKEN")),
      LINKSENSE_COLLABORATION_MODE: z.literal("default").parse(environment.LINKSENSE_COLLABORATION_MODE),
    };
    return {
      transport: taskTransport(path.join(bin, "linksense-connection-mcp"), [connectionProvider.parse(target.provider)],
        target.workspace, env, input.processIdentity),
      startupTimeout: mcpDefaultStartupTimeoutSeconds * 1000, toolTimeout: mcpDefaultToolTimeoutSeconds * 1000,
    };
  }
  const headers = new Headers();
  function header(name: string, value: string, auth = false) {
    validateMcpHeader(name, value, auth);
    if (headers.has(name)) throw new Error("Duplicate MCP header");
    headers.set(name, value);
    // A server can echo a normalized header or just the credential after
    // the Authorization scheme, including for a statically configured token.
    const normalized = value.trim();
    secrets.add(normalized);
    if (name.toLowerCase() === "authorization") secrets.add(normalized.replace(/^\S+\s+/u, ""));
  }

  const staticValues: Record<string, string> = {};
  const stdio = (descriptor: PersonalStdioDescriptor, cwd: string) => {
    // Project user-defined variables only after setpriv has run.
    const env = { ...runtimeEnvironment };
    for (const { name, source } of descriptor.environmentVariables) {
      // Mailbox usernames legitimately occur in message senders and recipients.
      // Authentication-shaped names always win, so EMAIL_PASSWORD stays protected.
      const identityMetadata = stdioIdentityEnvironmentName.test(name) && !staticCredentialEnvironmentName.test(name);
      env[source] = Object.hasOwn(staticValues, source) ? staticValues[source]! : credential(source, identityMetadata);
    }
    const command = descriptor.environmentVariables.length > 0
      ? { command: "linksense-plugin-stdio", args: [encodePersonalStdioDescriptor(descriptor)] }
      : normalizePersonalStdioCommand(descriptor.command, descriptor.args);
    return taskTransport(command.command, command.args, cwd, env, input.processIdentity);
  };
  if (target.kind === "personal") {
    const server = target.server;
    const startupTimeout = server.startupTimeoutSeconds * 1000;
    const toolTimeout = server.toolTimeoutSeconds * 1000;
    let transport: Transport;
    if (server.transport === "stdio") {
      // Personal commands can reference files in their task. An application's
      // publisher-bound command must not load scripts from the recipient's workspace.
      transport = stdio({
        version: 1, command: server.command, args: server.args, environmentVariables: server.environmentVariables,
      }, target.workspace ?? runtimeEnvironment.LINKSENSE_USER_NODE_PROJECT ?? runtimeEnvironment.HOME ?? "");
    } else {
      const auth = server.credential;
      if (auth?.type === "bearer") header("Authorization", "Bearer " + credential(auth.source), true);
      if (auth?.type === "api_key") header(auth.headerName, credential(auth.source), true);
      for (const mapped of server.requestHeaders ?? []) header(mapped.headerName, credential(mapped.source));
      transport = httpTransport(server.url, headers, Math.max(startupTimeout, toolTimeout));
    }
    return { transport, startupTimeout, toolTimeout };
  }

  const server = pluginServer.parse(target.server);
  const startupTimeout = server.startup_timeout_ms ??
    Math.ceil((server.startup_timeout_sec ?? mcpDefaultStartupTimeoutSeconds) * 1000);
  const toolTimeout = Math.ceil(server.tool_timeout_sec * 1000);
  let transport: Transport;
  if (server.url !== undefined) {
    if (server.bearer_token_env_var) header("Authorization", "Bearer " + credential(server.bearer_token_env_var), true);
    for (const [name, source] of Object.entries(server.env_http_headers ?? {})) header(name, credential(source), true);
    for (const [name, value] of Object.entries(server.http_headers ?? {})) {
      header(name, value, true);
    }
    transport = httpTransport(server.url, headers, Math.max(startupTimeout, toolTimeout));
  } else {
    const root = await realpath(target.root);
    const expandRoot = (value: string) => value.replace(/\$\{(?:CODEX|CLAUDE)_PLUGIN_ROOT\}/gu, () => root);
    const cwd = await realpath(path.resolve(root, expandRoot(server.cwd ?? ".")));
    const relative = path.relative(root, cwd);
    if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) {
      throw new Error("Invalid plugin directory");
    }
    const descriptor: PersonalStdioDescriptor = server.command === "linksense-plugin-stdio"
      ? decodePersonalStdioDescriptor(server.args[0] ?? "")
      : { version: 1, command: server.command, args: server.args, environmentVariables: [] };
    descriptor.command = expandRoot(descriptor.command);
    descriptor.args = descriptor.args.map(expandRoot);
    const declared = new Set(server.env_vars.flatMap(entry =>
      typeof entry === "string" ? [entry] : entry.source === "remote" ? [] : [entry.name],
    ));
    for (const { source } of descriptor.environmentVariables) {
      if (!declared.has(pluginSource.parse(source))) throw new Error("Undeclared plugin credential");
    }
    for (const [index, [name, value]] of Object.entries(server.env ?? {}).entries()) {
      if (descriptor.environmentVariables.some(mapping => mapping.name === name)) continue;
      const source = "LINKSENSE_MCP_STDIO_" + index.toString(16).toUpperCase().padStart(32, "0");
      const expanded = expandRoot(value);
      // Static environment also contains ordinary settings such as PYTHONUTF8=1,
      // timeouts and domains, which legitimately occur in schemas and results.
      // Only authentication-shaped names are safe substring needles here;
      // declared credential mappings remain protected by credential().
      if (expanded && staticCredentialEnvironmentName.test(name)) secrets.add(expanded);
      staticValues[source] = expanded;
      descriptor.environmentVariables.push({ name, source });
    }
    transport = stdio(descriptor, cwd);
  }
  return { transport, startupTimeout, toolTimeout, enabled: server.enabled_tools, disabled: server.disabled_tools };
}

function rejectCredentialEcho(value: unknown, secrets: Set<string>): void {
  if (!secrets.size) return;
  // Inspect raw data, including server-defined keys in schemas and metadata.
  // JSON syntax and booleans can coincide with ordinary settings such as "false".
  if (typeof value === "string" || typeof value === "number") {
    const text = String(value);
    for (const secret of secrets) {
      if (text.includes(secret)) throw new Error("Sensitive MCP response");
    }
  } else if (Array.isArray(value)) {
    for (const item of value) rejectCredentialEcho(item, secrets);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      rejectCredentialEcho(key, secrets);
      rejectCredentialEcho(item, secrets);
    }
  }
}

export async function openCapabilityMcpClient(input: ClientInput): Promise<CapabilityMcpClient> {
  const secrets = new Set<string>();
  const validator = new AjvJsonSchemaValidator();
  const client = new Client({ name: "linksense-worker", version: "1.0.0" }, {
    capabilities: {},
    // The SDK compiles output schemas before listTools resolves. Protect even
    // validation warnings from a server that echoes a credential in its schema.
    jsonSchemaValidator: {
      getValidator(schema) {
        rejectCredentialEcho(schema, secrets);
        return validator.getValidator(schema);
      },
    },
  });
  let closing: Promise<void> | undefined;
  const onAbort = () => { void close(); };
  function close() {
    input.signal.removeEventListener("abort", onAbort);
    return closing ??= (async () => {
      if (client.transport instanceof StreamableHTTPClientTransport && !input.signal.aborted) {
        await client.transport.terminateSession().catch(() => undefined);
      }
      await client.close().catch(() => undefined);
    })();
  }
  try {
    const config = await prepare(input, secrets);
    input.signal.throwIfAborted();
    input.signal.addEventListener("abort", onAbort, { once: true });
    const signal = AbortSignal.any([input.signal, AbortSignal.timeout(config.startupTimeout)]);
    const options = { signal, timeout: config.startupTimeout };
    const tools: Tool[] = [];
    const validators = new Map<string, ReturnType<AjvJsonSchemaValidator["getValidator"]>>();
    const cursors = new Set<string>();
    // connect also sends an initialized notification without an SDK request timeout.
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      await client.connect(config.transport, options);
      if (config.transport.sessionId) secrets.add(config.transport.sessionId);
      let cursor: string | undefined;
      do {
        const page = await client.listTools(cursor ? { cursor } : undefined, options);
        for (const tool of page.tools) {
          if ((config.enabled && !config.enabled.includes(tool.name)) || config.disabled?.includes(tool.name)) continue;
          if (validators.has(tool.name) || tools.length >= 1024) throw new Error("Invalid MCP tool list");
          rejectCredentialEcho(Object.values(tool), secrets);
          const { properties, required, ...schema } = tool.inputSchema;
          validators.set(tool.name, new AjvJsonSchemaValidator().getValidator({
            ...schema,
            ...(properties === undefined ? {} : { properties }),
            ...(required === undefined ? {} : { required }),
          }));
          tools.push(tool);
        }
        cursor = page.nextCursor;
        if (cursor) {
          if (cursors.has(cursor) || cursors.size >= 64) throw new Error("Invalid MCP page");
          cursors.add(cursor);
        }
      } while (cursor);
      signal.throwIfAborted();
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
    return {
      tools, close,
      async call(name, args, callSignal) {
        const signal = AbortSignal.any([input.signal, callSignal, AbortSignal.timeout(config.toolTimeout)]);
        try {
          signal.throwIfAborted();
          if (closing || !validators.get(name)?.(args).valid) throw new Error("Invalid MCP call");
          const result = CallToolResultSchema.parse(await client.callTool(
            { name, arguments: args }, undefined, { signal, timeout: config.toolTimeout },
          ));
          signal.throwIfAborted();
          // The SDK fixes the envelope keys and block type (e.g. "content"
          // and "text"). Extra result fields and nested data are server-defined.
          const { content, structuredContent, _meta, isError, ...extra } = result;
          rejectCredentialEcho([structuredContent, _meta, isError, extra], secrets);
          for (const block of content) {
            for (const [key, field] of Object.entries(block)) {
              if (key !== "type") rejectCredentialEcho(field, secrets);
            }
          }
          return result;
        } catch {
          // The SDK may leave a pending HTTP stream open after cancellation.
          if (signal.aborted) await close();
          // RPC diagnostics can contain headers or arguments.
          throw new Error("MCP tool call failed");
        }
      },
    };
  } catch {
    await close();
    throw new Error("MCP service unavailable");
  }
}
