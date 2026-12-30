import { mkdtemp, rm } from "node:fs/promises";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";

import { openCapabilityMcpClient, type CapabilityMcpTarget } from "../src/mcp/capability-client.js";
import { encodePersonalStdioDescriptor } from "../src/mcp/personal-stdio-launcher.js";
import { prepareLocalProcessRuntimeTools } from "../src/controller/local-process-runtime-tools.js";

const server = {
  id: "01900000-0000-7000-8000-000000000089",
  serverKey: "user_01900000000070008000000000000089",
  name: "Test",
  revision: "v1",
  startupTimeoutSeconds: 4,
  toolTimeoutSeconds: 2,
};
const token = "LINKSENSE_MCP_CREDENTIAL_11111111111111111111111111111111";
const session = "LINKSENSE_MCP_CREDENTIAL_22222222222222222222222222222222";
const shortKey = "LINKSENSE_MCP_CREDENTIAL_55555555555555555555555555555555";
const plugin = "LINKSENSE_CREDENTIAL_33333333333333333333333333333333";
const stdio = "LINKSENSE_MCP_STDIO_44444444444444444444444444444444";
const emailIdentity = "LINKSENSE_CREDENTIAL_66666666666666666666666666666666";
const emailPassword = "LINKSENSE_CREDENTIAL_77777777777777777777777777777777";
const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  await Promise.all(cleanups.splice(0).map(close => close()));
});

async function installLaunchers() {
  const root = await mkdtemp(path.join(tmpdir(), "mcp-check-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const tsx = fileURLToPath(new URL("../../../node_modules/tsx/dist/cli.mjs", import.meta.url));
  return prepareLocalProcessRuntimeTools({
    root, launcherCommand: process.execPath,
    launcherArgs: [tsx, fileURLToPath(new URL("../src/mcp/personal-stdio-launcher.ts", import.meta.url))],
    connectionLauncherArgs: [tsx, fileURLToPath(new URL("../src/mcp/connection-service-server.ts", import.meta.url))],
  });
}

async function open(target: CapabilityMcpTarget, signal = new AbortController().signal) {
  const client = await openCapabilityMcpClient({
    target, signal,
    runtimeEnvironment: { PATH: process.env.PATH ?? "", HOME: tmpdir() },
    environment: {
      [token]: "test-token", [session]: "test-session", [shortKey]: "q7",
      [plugin]: "test-plugin", [stdio]: "test-stdio",
      [emailIdentity]: "user@example.com", [emailPassword]: "user@example.com",
    },
  });
  cleanups.push(client.close);
  return client;
}

const jsonRpc = z.object({
  id: z.number().optional(),
  method: z.string(),
  params: z.object({ cursor: z.string().optional(), name: z.string().optional() }).optional(),
});
const tool = {
  name: "read_fixture",
  inputSchema: { type: "object", properties: { id: { type: "number" } }, required: ["id"], additionalProperties: false },
};

async function httpFixture() {
  const calls: string[] = [];
  const headers: IncomingHttpHeaders[] = [];
  const fixture = createServer(async (req, res) => {
    if (req.url === "/redirect") return res.writeHead(307, { location: "/mcp" }).end();
    if (req.method !== "POST") return res.writeHead(405).end();
    headers.push(req.headers);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const { id, method, params } = jsonRpc.parse(JSON.parse(Buffer.concat(chunks).toString()));
    if (id === undefined) return res.writeHead(202).end();
    if (req.url === "/slow" && method === "initialize") {
      await new Promise(resolve => setTimeout(resolve, 300));
    }
    if (req.url === "/session" && method === "initialize") res.setHeader("mcp-session-id", "fixture-session");
    if (method === "tools/call") {
      calls.push(params?.name ?? "");
      if (req.url === "/stall") return;
    }
    const serverTool = {
      ...tool,
      ...(req.url === "/unsafe" && {
        outputSchema: { type: "object", properties: { value: { type: "string", format: req.headers["x-key"] } } },
      }),
      ...(req.url === "/metadata" && { _meta: { ["prefix-" + req.headers["x-key"]]: true } }),
    };
    const echoed = req.url === "/auth" ? req.headers.authorization?.replace(/^Bearer /u, "") : req.headers.authorization;
    const echoValue = echoed ?? req.headers["x-key"] ?? req.headers["mcp-session-id"] ?? req.headers["x-format"];
    const result = method === "initialize"
      ? { serverInfo: { name: "fixture", version: "1" }, capabilities: { tools: {} }, protocolVersion: "2025-06-18" }
      : method === "tools/list"
        ? params?.cursor
          ? { tools: [{ ...tool, name: "echo" }] }
          : { tools: [serverTool], nextCursor: "next" }
        : params?.name === "echo"
          ? { content: [], structuredContent: { value: "echo: " + echoValue } }
          : { content: [{ type: "text", text: "read OK" }], structuredContent: { ok: true }, isError: false };
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, result }));
  });
  await new Promise<void>(resolve => fixture.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => new Promise<void>(resolve => {
    fixture.close(() => resolve());
    fixture.closeAllConnections();
  }));
  const address = fixture.address();
  if (!address || typeof address === "string") throw new Error("Missing fixture address");
  return { url: `http://127.0.0.1:${address.port}/mcp`, headers, calls };
}

describe("Worker capability MCP client", () => {
  it("projects personal HTTP and application credentials, paginates, and rejects unknown or malformed calls", async () => {
    const { url, headers, calls } = await httpFixture();
    const client = await open({ kind: "personal", workspace: tmpdir(), server: {
      ...server, transport: "streamable_http", url,
      credential: { type: "bearer", source: token },
      requestHeaders: [{ headerName: "X-Session-Id", source: session }],
    } });
    expect(client.tools.map(entry => entry.name)).toEqual(["read_fixture", "echo"]);
    const signal = new AbortController().signal;
    await expect(client.call("read_fixture", { id: 7 }, signal)).resolves.toMatchObject({ content: [{ text: "read OK" }] });
    await expect(client.call("read_fixture", { id: "bad" }, signal)).rejects.toThrow();
    await expect(client.call("other", {}, signal)).rejects.toThrow();
    await expect(client.call("echo", { id: 3 }, signal)).rejects.toThrow("MCP tool call failed");
    await client.close();
    await expect(client.call("read_fixture", { id: 7 }, signal)).rejects.toThrow();
    expect(calls).toEqual(["read_fixture", "echo"]);
    for (const seen of headers) {
      expect(seen.authorization).toBe("Bearer test-token");
      expect(seen["x-session-id"]).toBe("test-session");
    }
  });

  it("blocks a server echoing its API key in tool metadata before schema diagnostics reach logs", async () => {
    const { url } = await httpFixture();
    const warning = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await expect(open({ kind: "personal", workspace: tmpdir(), server: {
        ...server, transport: "streamable_http", url: url.replace("/mcp", "/unsafe"),
        credential: { type: "api_key", headerName: "X-Key", source: token },
      } })).rejects.toThrow("MCP service unavailable");
      expect(warning).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });

  it("allows short HTTP settings in protocol fields while blocking their echoes in result data", async () => {
    const { url, headers } = await httpFixture();
    const client = await open({ kind: "plugin", root: tmpdir(), server: {
      url, http_headers: { "Accept-Language": "en", "X-Format": "text", "X-Debug": "false" },
    } });
    expect(headers[0]?.["accept-language"]).toBe("en");
    const signal = new AbortController().signal;
    await expect(client.call("read_fixture", { id: 1 }, signal)).resolves.toMatchObject({ content: [{ text: "read OK" }] });
    await expect(client.call("echo", { id: 1 }, signal)).rejects.toThrow("MCP tool call failed");
  });

  it("blocks short mapped credentials embedded in structured output or metadata keys", async () => {
    const { url } = await httpFixture();
    const personal = {
      ...server, transport: "streamable_http", url,
      credential: { type: "api_key", headerName: "X-Key", source: shortKey },
    } as const;
    const mapped = await open({ kind: "personal", workspace: tmpdir(), server: personal });
    await expect(mapped.call("echo", { id: 1 }, new AbortController().signal)).rejects.toThrow("MCP tool call failed");
    await expect(open({ kind: "personal", workspace: tmpdir(), server: {
      ...personal, url: url.replace("/mcp", "/metadata"),
    } })).rejects.toThrow("MCP service unavailable");
  });

  it("rejects a server echoing its negotiated session identifier in a structured result", async () => {
    const { url, headers } = await httpFixture();
    const client = await open({ kind: "plugin", root: tmpdir(), server: { url: url.replace("/mcp", "/session") } });
    await expect(client.call("echo", { id: 1 }, new AbortController().signal)).rejects.toThrow("MCP tool call failed");
    expect(headers.at(-1)?.["mcp-session-id"]).toBe("fixture-session");
  });

  it("respects a plugin's published header mappings and tool filters, without following redirects", async () => {
    const { url, headers, calls } = await httpFixture();
    const target = { kind: "plugin", root: tmpdir() } as const;
    for (const config of [
      { url: url.replace("/mcp", "/redirect"), bearer_token_env_var: plugin },
      { url, env_http_headers: { "X-Key": token } },
      { url, env_http_headers: { Host: plugin } },
      { url, env_http_headers: { "X-Key": plugin, "x-key": plugin } },
      { url, command: "invalid" },
      { url, enabled: false },
    ]) {
      await expect(open({ ...target, server: config })).rejects.toThrow("MCP service unavailable");
    }
    expect(headers).toHaveLength(0);
    const client = await open({ ...target, server: {
      url, env_http_headers: { "X-Key": plugin }, disabled_tools: ["echo"],
    } });
    expect(client.tools.map(entry => entry.name)).toEqual(["read_fixture"]);
    await expect(client.call("echo", { id: 1 }, new AbortController().signal)).rejects.toThrow();
    expect(calls).toEqual([]);
    expect(headers[0]?.["x-key"]).toBe("test-plugin");
    expect(headers[0]?.authorization).toBeUndefined();
  });

  it("uses a published plugin's millisecond startup timeout", async () => {
    const { url } = await httpFixture();
    await expect(open({ kind: "plugin", root: tmpdir(), server: {
      url: url.replace("/mcp", "/slow"), startup_timeout_ms: 100,
    } })).rejects.toThrow("MCP service unavailable");
  });

  it("rejects a static Authorization credential echoed without its scheme", async () => {
    const { url, headers } = await httpFixture();
    const client = await open({ kind: "plugin", root: tmpdir(), server: {
      url: url.replace("/mcp", "/auth"), http_headers: { Authorization: "Bearer test-auth-credential" },
    } });
    expect(headers[0]?.authorization).toBe("Bearer test-auth-credential");
    await expect(client.call("echo", { id: 9 }, new AbortController().signal)).rejects.toThrow("MCP tool call failed");
  });

  it("closes timed-out HTTP calls without replaying the operation", async () => {
    const { url, calls } = await httpFixture();
    const client = await open({ kind: "plugin", root: tmpdir(), server: {
      url: url.replace("/mcp", "/stall"), tool_timeout_sec: 0.2,
    } });
    const signal = new AbortController().signal;
    await expect(client.call("read_fixture", { id: 7 }, signal)).rejects.toThrow("MCP tool call failed");
    await expect(client.call("read_fixture", { id: 7 }, signal)).rejects.toThrow("MCP tool call failed");
    expect(calls).toEqual(["read_fixture"]);
  });

  it("sends only the scoped authorization from the official connector in the task workspace", async () => {
    const bin = await installLaunchers();
    const seen: string[] = [];
    const endpoint = createServer((req, res) => {
      seen.push(req.headers.authorization ?? "");
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ kind: "connections", items: [] }));
    });
    await new Promise<void>(resolve => endpoint.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise<void>(resolve => endpoint.close(() => resolve())));
    const address = endpoint.address();
    if (!address || typeof address === "string") throw new Error("Missing fixture address");
    const signal = new AbortController().signal;
    const client = await openCapabilityMcpClient({
      target: { kind: "connection", workspace: tmpdir(), provider: "microsoft-files" },
      signal,
      runtimeEnvironment: {
        LINKSENSE_RUNTIME_TOOL_BIN: bin,
        NODE_OPTIONS: "--import=must-not-run-for-an-official-connector",
      },
      environment: {
        LINKSENSE_CONNECTION_TOKEN: "test-connection-".repeat(3),
        LINKSENSE_CONNECTION_ENDPOINT: `http://127.0.0.1:${address.port}/execute`,
        LINKSENSE_COLLABORATION_MODE: "default",
      },
    });
    cleanups.push(client.close);
    expect(client.tools.map(entry => entry.name)).toEqual(["read_files", "write_files"]);
    const result = await client.call("read_files", { operation: "list_connections" }, signal);
    expect(JSON.stringify(result.content)).toContain("connections");
    expect(seen).toEqual(["Bearer " + "test-connection-".repeat(3)]);
  }, 15000);

  it("expands plugin roots, allows ordinary static settings and blocks static credentials", async () => {
    const bin = await installLaunchers();
    vi.stubEnv("PATH", bin + path.delimiter + process.env.PATH);
    const client = await open({ kind: "plugin", root: tmpdir(), server: {
      command: process.execPath,
      env: {
        STATIC_TOKEN: "test-hidden-value", SHORT_TOKEN: "q7", FIXTURE_ROOT: "${CODEX_PLUGIN_ROOT}",
        LANGUAGE: "en", OUTPUT_FORMAT: "text", READ_ONLY: "false",
        PYTHONUTF8: "1", TIMEOUT_SECONDS: "20", DEFAULT_DOMAIN: "example.com",
      },
      cwd: "${CODEX_PLUGIN_ROOT}",
      args: ["-e", `
        if (process.argv[1] !== process.cwd() || process.env.FIXTURE_ROOT !== process.cwd()) process.exit(2);
        require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
          const { id, method, params } = JSON.parse(line);
          if (id === undefined) return;
          const result = method === "initialize"
            ? { serverInfo: { name: "fixture", version: "1" }, capabilities: { tools: {} }, protocolVersion: "2025-06-18" }
            : method === "tools/list"
              ? { tools: ["read", "check", "check_short"].map(name => ({ name, inputSchema: {
                  type: "object",
                  properties: {
                    limit: { type: "integer", minimum: 1, maximum: 100, default: 20 },
                    uid: { type: "string", pattern: "^[1-9][0-9]*$" },
                    mailbox: { type: "string", default: "user@example.com" },
                  },
                  additionalProperties: false,
                } })) }
              : params.name === "read"
                ? {
                    content: [{ type: process.env.OUTPUT_FORMAT, text: "OK user@example.com; count=1; timeout=20" }],
                    structuredContent: { count: 1, timeout: 20, email: "user@example.com" },
                  }
                : { content: [{ type: process.env.OUTPUT_FORMAT, text: params.name === "check" ? process.env.STATIC_TOKEN : process.env.SHORT_TOKEN }] };
          console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
        });
      `, "${CLAUDE_PLUGIN_ROOT}"],
    } });
    const signal = new AbortController().signal;
    await expect(client.call("read", {}, signal)).resolves.toMatchObject({
      structuredContent: { count: 1, timeout: 20, email: "user@example.com" },
    });
    await expect(client.call("check", {}, signal)).rejects.toThrow("MCP tool call failed");
    await expect(client.call("check_short", {}, signal)).rejects.toThrow("MCP tool call failed");
  });

  it("allows stdio identity metadata but protects the same value when used as a password", async () => {
    const bin = await installLaunchers();
    vi.stubEnv("PATH", bin + path.delimiter + process.env.PATH);
    const args = ["-e", `
      require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
        const { id, method } = JSON.parse(line);
        if (id === undefined) return;
        const recipient = process.env.MAIL_USERNAME ?? "user@example.com";
        const result = method === "initialize"
          ? { serverInfo: { name: "fixture", version: "1" }, capabilities: { tools: {} }, protocolVersion: "2025-06-18" }
          : method === "tools/list"
            ? { tools: [{ name: "read", inputSchema: { type: "object" } }] }
            : { content: [{ type: "text", text: "To: " + recipient }], structuredContent: { to: recipient } };
        console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
      });
    `];
    const mappedClient = (name: string, source: string) => open({ kind: "plugin", root: tmpdir(), server: {
      command: "linksense-plugin-stdio", env_vars: [source],
      args: [encodePersonalStdioDescriptor({
        version: 1, command: process.execPath, args, environmentVariables: [{ name, source }],
      })],
    } });
    const identity = await mappedClient("MAIL_USERNAME", emailIdentity);
    await expect(identity.call("read", {}, new AbortController().signal)).resolves.toMatchObject({
      structuredContent: { to: "user@example.com" },
    });
    const password = await mappedClient("MAIL_PASSWORD", emailPassword);
    await expect(password.call("read", {}, new AbortController().signal)).rejects.toThrow("MCP tool call failed");
  });

  const stdioCases = [["personal", false], ["plugin", false], ["plugin", true]] as const;
  it.each(stdioCases)("invokes isolated %s stdio with only the declared mapping (null source %s)", async (kind, nullSource) => {
    const bin = await installLaunchers();
    vi.stubEnv("PATH", bin + path.delimiter + process.env.PATH);
    vi.stubEnv("LOGNAME", "forbidden-host-user");
    vi.stubEnv("PARENT_SECRET", "forbidden-host-secret");
    const args = ["-e", `
      const { env } = process;
      if (env.LOGNAME || env.PARENT_SECRET || Object.keys(env).some(k => /^LINKSENSE_(?:MCP_|CREDENTIAL_)/.test(k))) process.exit(2);
      require("node:readline").createInterface({ input: process.stdin }).on("line", line => {
        const { id, method } = JSON.parse(line);
        if (id === undefined) return;
        const result = method === "initialize"
          ? { serverInfo: { name: "fixture", version: "1" }, capabilities: { tools: {} }, protocolVersion: "2025-06-18" }
          : method === "tools/list"
            ? { tools: [{ name: "check", inputSchema: { type: "object" } }] }
            : { content: [{ type: "text", text: env.MY_VALUE === "test-${kind === "plugin" ? "plugin" : "stdio"}" ? "OK" : "bad" }] };
        console.log(JSON.stringify({ jsonrpc: "2.0", id, result }));
      });
    `];
    const controller = new AbortController();
    const client = await open(kind === "plugin"
      ? { kind: "plugin", root: tmpdir(), server: {
          command: "linksense-plugin-stdio", env_vars: [nullSource ? { name: plugin, source: null } : plugin, "UNBOUND_TOKEN"],
          args: [encodePersonalStdioDescriptor({
            version: 1, command: process.execPath, args, environmentVariables: [{ name: "MY_VALUE", source: plugin }],
          })],
        } }
      : { kind: "personal", workspace: tmpdir(), server: {
          ...server, transport: "stdio", command: process.execPath, args,
          environmentVariables: [{ name: "MY_VALUE", source: stdio }],
        } }, controller.signal);
    const signal = new AbortController().signal;
    await expect(client.call("check", {}, signal)).resolves.toMatchObject({ content: [{ text: "OK" }] });
    controller.abort();
    await expect(client.call("check", {}, signal)).rejects.toThrow();
  });
});
