import { createServer } from "node:http";
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import { createCredentialRequestTransformation, generateSandboxCredentialPlaceholder } from "@ai-sdk/harness/utils";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  HarnessWorkerSandbox,
  type HarnessSandboxTurnScope,
  attachHarnessSandboxChannel,
  createHarnessGatewayProxy,
} from "../src/controller/harness-sandbox-channel.js";
import { deferred } from "./deferred.js";
import { ownerWorkerSecret } from "../src/controller/storage-key.js";
import {
  runtimeAiHarnessHeader,
  runtimeBindingEpochHeader,
  runtimeBindingOwnerHeader,
  runtimeServiceSessionHeader,
  runtimeWorkspaceHeader,
} from "@linksense/shared";

type Cleanup = () => Promise<void>;
const cleanups: Cleanup[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup().catch(() => undefined);
  }
});

async function readAll(stream: ReadableStream<Uint8Array>): Promise<string> {
  const reader = stream.getReader();
  const chunks: Buffer[] = [];
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    chunks.push(Buffer.from(chunk.value));
  }
  reader.releaseLock();
  return Buffer.concat(chunks).toString("utf8");
}

async function createChannelFixture(options: {
  runtimeEnvironment?: Record<string, string>;
  ownerScopedSecret?: boolean;
  modelGatewayBaseUrl?: string;
} = {}) {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "linksense-sandbox-channel-")));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const home = path.join(root, "home");
  const workspace = path.join(home, "workspace");
  await mkdir(workspace, { recursive: true });
  const outsideDirectory = path.join(root, "outside-dir");
  await mkdir(outsideDirectory, { recursive: true });
  await writeFile(path.join(root, "outside.txt"), "owner data", "utf8");

  const ownerId = randomUUID();
  const conversationId = randomUUID();
  let runtimeGeneration: string = randomUUID();
  const projectionTurnId = randomUUID();
  const serviceSessionId = randomUUID();
  const sharedSecret = "s".repeat(40);
  let scope: HarnessSandboxTurnScope = {
    ownerId,
    serviceSessionId,
    projectionTurnId,
    runtimeGeneration,
    harness: "ai-sdk",
    workspacePath: "workspace",
    readableAttachmentPaths: [path.join(home, "outside.txt")],
    fence: { ownerInstanceId: "controller-a", ownerLeaseEpoch: 3 },
    lease: { token: randomUUID() },
  };
  const workspaceManager = {
    ownerFor: () => ownerId,
    pathsFor() {
      return {
        home,
        ownerControl: path.join(root, "control"),
        control: path.join(root, "control", conversationId),
        taskControl: path.join(root, "control", conversationId),
        workspace,
        codexHome: path.join(home, ".codex"),
      };
    },
    readRuntimeGeneration: async () => runtimeGeneration,
  };
  const server = createServer((_request, response) => {
    response.writeHead(404);
    response.end();
  });
  const channel = attachHarnessSandboxChannel(server, {
    sharedSecret,
    ...(options.ownerScopedSecret ? { sharedSecretIsOwnerScoped: true } : {}),
    workspaceManager,
    getTurnScope: id => id === conversationId ? scope : undefined,
    ...(options.modelGatewayBaseUrl ? { modelGatewayBaseUrl: options.modelGatewayBaseUrl } : {}),
    ...(options.runtimeEnvironment
      ? { runtimeEnvironmentForOwner: async () => options.runtimeEnvironment! }
      : {}),
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(async () => {
    await channel.close();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  const serverAddress = server.address();
  if (!serverAddress || typeof serverAddress === "string") throw new Error("no server port");
  const endpoint = `http://127.0.0.1:${serverAddress.port}`;
  const headers = (revision = 1, overrides: Record<string, string> = {}) => ({
    authorization: `Bearer ${options.ownerScopedSecret ? sharedSecret : ownerWorkerSecret(ownerId, sharedSecret, serviceSessionId)}`,
    "x-linksense-owner-id": ownerId,
    "x-linksense-conversation-id": conversationId,
    "x-linksense-runtime-generation": runtimeGeneration,
    "x-linksense-projection-turn-id": projectionTurnId,
    "x-linksense-binding-revision": String(revision),
    [runtimeAiHarnessHeader]: scope.harness,
    [runtimeWorkspaceHeader]: scope.workspacePath,
    [runtimeBindingOwnerHeader]: scope.fence!.ownerInstanceId,
    [runtimeBindingEpochHeader]: String(scope.fence!.ownerLeaseEpoch),
    "x-linksense-binding-expires-at": String(Date.now() + 60_000),
    [runtimeServiceSessionHeader]: serviceSessionId,
    ...overrides,
  });
  return {
    root,
    home,
    workspace,
    outsideDirectory,
    ownerId,
    conversationId,
    projectionTurnId,
    serviceSessionId,
    endpoint,
    headers,
    get scope() { return scope; },
    updateScope(update: Partial<HarnessSandboxTurnScope>) {
      scope = { ...scope, ...update };
      runtimeGeneration = scope.runtimeGeneration;
    },
    revoke() { channel.revoke(conversationId); },
    async connect(revision = 1, overrides: Record<string, string> = {}) {
      let lastError: unknown;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        try {
          const sandbox = await HarnessWorkerSandbox.connect(
            endpoint,
            headers(revision, overrides),
            { sessionId: `session-${randomUUID()}` },
          );
          cleanups.push(() => sandbox.destroy());
          return sandbox;
        } catch (error) {
          lastError = error;
          await new Promise((resolve) => setTimeout(resolve, 10));
        }
      }
      throw lastError;
    },
  };
}

describe("harness worker sandbox channel", () => {
  it("closes safely before the caller waits for a spawned process", async () => {
    const fixture = await createChannelFixture();
    const closed = deferred<void>();
    const sandbox = await HarnessWorkerSandbox.connect(fixture.endpoint, fixture.headers(), {
      sessionId: randomUUID(),
      onClose: () => closed.resolve(),
    });
    cleanups.push(() => sandbox.destroy());
    const child = await sandbox.spawn({ command: "sleep 60" });

    fixture.revoke();
    await closed.promise;
    // Let Node report any unhandled rejection before attaching the caller's wait.
    await new Promise<void>((resolve) => setImmediate(resolve));
    await expect(child.wait()).rejects.toThrow("worker sandbox channel closed");
  });

  it("allows takeover at the same revision only after the Worker installs the new turn fence", async () => {
    const fixture = await createChannelFixture();
    const first = await fixture.connect(7);
    const oldHeaders = fixture.headers(8);
    const connect = (headers: Record<string, string>) =>
      HarnessWorkerSandbox.connect(fixture.endpoint, headers, { sessionId: randomUUID() });
    for (const mismatch of [
      { [runtimeBindingOwnerHeader]: "controller-b" },
      { [runtimeBindingEpochHeader]: "4" },
      { "x-linksense-projection-turn-id": randomUUID() },
      { "x-linksense-binding-expires-at": String(Date.now() - 1) },
      { [runtimeAiHarnessHeader]: "pi" },
      { [runtimeWorkspaceHeader]: "other" },
    ]) {
      await expect(connect(fixture.headers(8, mismatch))).rejects.toThrow(/403/u);
    }
    expect(await first.stat({ path: "." })).toMatchObject({ type: "directory" });
    const child = await first.spawn({ command: "sleep 60" });
    const stopped = expect(child.wait()).rejects.toThrow(/closed/u);
    fixture.updateScope({ fence: { ownerInstanceId: "controller-b", ownerLeaseEpoch: 4 } });
    const next = await fixture.connect(7);
    await stopped;
    await expect(connect(oldHeaders)).rejects.toThrow(/403/u);
    expect(await next.stat({ path: "." })).toMatchObject({ type: "directory" });
    fixture.revoke();
    await vi.waitFor(async () => expect(next.stat({ path: "." })).rejects.toThrow(/closed/u));
  });

  it("expires a disconnected Controller's authority after the last confirmed renewal", async () => {
    const fixture = await createChannelFixture();
    const closed = deferred<void>();
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    try {
      const sandbox = await HarnessWorkerSandbox.connect(
        fixture.endpoint,
        fixture.headers(1, { "x-linksense-binding-expires-at": String(Date.now() + 30_000) }),
        { sessionId: randomUUID(), onClose: () => closed.resolve() },
      );
      cleanups.push(() => sandbox.destroy());
      sandbox.renewLease(Date.now() + 60_000);
      await sandbox.stat({ path: "." });
      await vi.advanceTimersByTimeAsync(35_000);
      expect(await sandbox.stat({ path: "." })).toMatchObject({ type: "directory" });
      await vi.advanceTimersByTimeAsync(25_000);
      await closed.promise;
      await expect(sandbox.stat({ path: "." })).rejects.toThrow(/closed/u);
    } finally {
      vi.useRealTimers();
    }
  });

  it("limits Codex reads to bounded regular files in the workspace and explicitly authorized attachments", async () => {
    const fixture = await createChannelFixture();
    fixture.updateScope({ harness: "codex" });
    const sandbox = await fixture.connect();
    const external = path.join(fixture.home, "outside.txt");
    await writeFile(external, "authorized");
    await writeFile(path.join(fixture.home, "private.txt"), "private");
    await writeFile(path.join(fixture.workspace, "big"), Buffer.alloc(512 * 1024 + 1));
    expect(await sandbox.readTextFile({ path: "../outside.txt" })).toBe("authorized");
    await expect(sandbox.readTextFile({ path: "../private.txt" })).rejects.toThrow();
    await expect(sandbox.writeTextFile({ path: external, content: "edit" })).rejects.toThrow();
    await expect(sandbox.deleteFile({ path: external })).rejects.toThrow();
    await expect(sandbox.readTextFile({ path: "big" })).rejects.toThrow(/limit/u);
    await expect(sandbox.readBinaryFile({ path: "big" })).rejects.toThrow(/limit/u);
    await link(external, path.join(fixture.workspace, "alias"));
    await expect(sandbox.readTextFile({ path: "alias" })).rejects.toThrow();
    await expect(sandbox.readTextFile({ path: external })).rejects.toThrow();
  });

  it.each(["claude", "codex"] as const)("brokers %s credentials at a Worker loopback proxy scoped to the channel", async harness => {
    const requests: Array<{ path?: string | undefined; authorization?: string | undefined }> = [];
    const gateway = createServer((request, response) => {
      requests.push({ path: request.url, authorization: request.headers.authorization });
      response.end("ok");
    });
    await new Promise<void>(resolve => gateway.listen(0, "127.0.0.1", resolve));
    cleanups.push(async () => {
      gateway.closeAllConnections();
      await new Promise<void>(resolve => gateway.close(() => resolve()));
    });
    const address = gateway.address();
    if (!address || typeof address === "string") throw new Error("missing gateway port");
    const fixture = await createChannelFixture({ modelGatewayBaseUrl: "http://127.0.0.1:" + address.port + "/v1" });
    fixture.updateScope({ harness });
    const sandbox = await fixture.connect();
    const baseUrl = sandbox.nativeGatewayBaseUrl;
    if (!baseUrl) throw new Error("missing Worker gateway proxy");
    expect(new URL(baseUrl).hostname).toBe("127.0.0.1");
    const endpoint = harness === "codex" ? "/responses" : "/messages";
    const placeholder = "Bearer " + generateSandboxCredentialPlaceholder();
    const authorization = "Bearer " + fixture.scope.lease.token;
    await sandbox.addRequestTransformations([createCredentialRequestTransformation({
      matchUrl: harness === "codex" ? baseUrl : baseUrl.replace(/\/v1$/u, ""),
      matchHeaders: { Authorization: placeholder },
      transformHeaders: { Authorization: authorization },
    })]);
    const request = (token: string) => fetch(baseUrl + endpoint, {
      method: "POST",
      headers: { authorization: token },
      body: "{}",
    });
    expect((await request("Bearer wrong")).ok).toBe(false);
    expect(requests).toEqual([]);
    expect(await (await request(placeholder)).text()).toBe("ok");
    expect(requests).toEqual([{ path: "/v1" + endpoint, authorization }]);
    fixture.revoke();
    await vi.waitFor(async () => expect(request(placeholder)).rejects.toThrow());
    expect(requests).toHaveLength(1);
  });

  it("authenticates, confines files to the owner home, runs processes and proxies /v1", async () => {
    const gatewayRequests: Array<{ url?: string | undefined; headers: Record<string, unknown> }> = [];
    const gatewayServer = createServer((request, response) => {
      gatewayRequests.push({ url: request.url, headers: request.headers });
      if (request.url === "/v1/redirect") {
        response.writeHead(302, { location: "http://example.invalid/" });
        response.end();
        return;
      }
      response.writeHead(200, { "content-type": "text/event-stream", "x-hidden": "no" });
      response.write("data: one\n\n");
      setTimeout(() => {
        response.end("data: two\n\n");
      }, 5);
    });
    await new Promise<void>((resolve) => gatewayServer.listen(0, "127.0.0.1", resolve));
    cleanups.push(async () => {
      gatewayServer.closeAllConnections();
      await new Promise<void>((resolve) => gatewayServer.close(() => resolve()));
    });
    const gatewayAddress = gatewayServer.address();
    if (!gatewayAddress || typeof gatewayAddress === "string") throw new Error("no gateway port");

    const fixture = await createChannelFixture({
      modelGatewayBaseUrl: "http://127.0.0.1:" + gatewayAddress.port + "/v1",
    });
    fixture.updateScope({ lease: { token: "transformed-token" } });
    const { endpoint, home, headers } = fixture;
    await writeFile(path.join(home, "outside.txt"), "owner data", "utf8");

    await expect(
      HarnessWorkerSandbox.connect(endpoint, headers(1, { authorization: "Bearer wrong" }), {
        sessionId: "bad-auth",
      }),
    ).rejects.toThrow();

    const sandbox = await HarnessWorkerSandbox.connect(endpoint, headers(1), {
      sessionId: "session-1",
    });
    cleanups.push(() => sandbox.destroy());

    // Reusing a binding revision is rejected.
    await expect(
      HarnessWorkerSandbox.connect(endpoint, headers(1), { sessionId: "session-1b" }),
    ).rejects.toThrow();

    await sandbox.writeTextFile({ path: "hello.txt", content: "你好" });
    expect(await sandbox.readTextFile({ path: "hello.txt" })).toBe("你好");
    expect(await sandbox.readTextFile({ path: "missing.txt" })).toBeNull();
    expect(Buffer.from((await sandbox.readBinaryFile({ path: "hello.txt" })) ?? []).toString("utf8")).toBe("你好");
    expect((await sandbox.stat({ path: "hello.txt" }))?.type).toBe("file");
    expect((await sandbox.listDirectory({ path: "." }))?.map((entry) => entry.name)).toContain("hello.txt");
    await expect(sandbox.readTextFile({ path: "../../outside.txt" })).rejects.toThrow(/escapes/u);
    expect(await sandbox.readTextFile({ path: path.join(home, "outside.txt") })).toBe("owner data");
    expect(await sandbox.deleteFile({ path: "missing.txt" })).toBe(false);
    expect(await sandbox.deleteFile({ path: "hello.txt" })).toBe(true);

    const runResult = await sandbox.run({
      command: "printf ok; printf bad >&2; exit 3",
    });
    expect(runResult).toEqual({ exitCode: 3, stdout: "ok", stderr: "bad" });

    const process = await sandbox.spawn({
      command: "stdin=$(cat); printf 'got:%s' \"$stdin\"; printf err >&2",
      stdin: true,
    });
    const writer = process.stdin.getWriter();
    await writer.write(Buffer.from("hello"));
    await writer.close();
    const [stdout, stderr, exit] = await Promise.all([
      readAll(process.stdout),
      readAll(process.stderr),
      process.wait(),
    ]);
    expect(stdout).toBe("got:hello");
    expect(stderr).toBe("err");
    expect(exit.exitCode).toBe(0);

    await sandbox.addRequestTransformations([{
      match: {
        host: "127.0.0.1",
        path: { exact: "/v1/chat/completions" },
        method: ["POST"],
        headers: [{
          key: { exact: "authorization" },
          value: { exact: "Bearer gateway-token" },
        }],
      },
      transform: { headers: { Authorization: "Bearer transformed-token" } },
    }]);
    const proxy = await createHarnessGatewayProxy(sandbox);
    cleanups.push(() => proxy.close());
    const proxyUrl = new URL(proxy.baseUrl);
    expect(proxyUrl.pathname).toMatch(/^\/[0-9a-f]{32}\/v1$/u);
    const gatewayRequestCount = gatewayRequests.length;
    const withoutCapability = await fetch(`${proxyUrl.origin}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer gateway-token", "content-type": "application/json" },
      body: "{}",
    });
    expect(withoutCapability.status).toBe(404);
    expect(gatewayRequests.length).toBe(gatewayRequestCount);
    expect(proxyUrl.hostname).toBe("127.0.0.1");
    const unrelated = await fetch(proxy.baseUrl + "/chat/completions", {
      method: "POST",
      headers: { authorization: "Bearer unrelated-turn", "content-type": "application/json" },
      body: "{}",
    });
    expect(unrelated.ok).toBe(false);
    expect(gatewayRequests).toHaveLength(gatewayRequestCount);
    const response = await fetch(`${proxy.baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        authorization: "Bearer gateway-token",
        "content-type": "application/json",
        "ai-language-model-id": "fixture-model",
        "ai-language-model-streaming": "true",
        "x-not-allowed": "secret",
      },
      body: "{}",
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("data: one\n\ndata: two\n\n");
    const forwarded = gatewayRequests.at(-1);
    expect(forwarded?.url).toBe("/v1/chat/completions");
    expect(forwarded?.headers.authorization).toBe("Bearer transformed-token");
    expect(forwarded?.headers["ai-language-model-id"]).toBe("fixture-model");
    expect(forwarded?.headers["ai-language-model-streaming"]).toBe("true");
    expect(forwarded?.headers["x-not-allowed"]).toBeUndefined();

    const messages = await fetch(`${proxy.baseUrl}/messages?beta=true`, {
      method: "POST",
      headers: { authorization: "Bearer transformed-token", "content-type": "application/json" },
      body: "{}",
    });
    expect(messages.status).toBe(200);
    expect(gatewayRequests.at(-1)?.url).toBe("/v1/messages?beta=true");

    const redirect = await fetch(`${proxy.baseUrl}/redirect`, {
      method: "POST",
      headers: { authorization: "Bearer transformed-token", "content-type": "application/json" },
      body: "{}",
      redirect: "manual",
    });
    expect(redirect.status).toBe(302);
  }, 15_000);
  it("rejects symlink escapes, strips Worker secrets and accepts new generation/harness revisions", async () => {
    const previousSecret = process.env.LINKSENSE_RUNNER_SHARED_SECRET;
    const previousLeak = process.env.LINKSENSE_SANDBOX_TEST_LEAK;
    process.env.LINKSENSE_RUNNER_SHARED_SECRET = "worker-secret-value";
    process.env.LINKSENSE_SANDBOX_TEST_LEAK = "process-secret-value";
    cleanups.push(async () => {
      if (previousSecret === undefined) delete process.env.LINKSENSE_RUNNER_SHARED_SECRET;
      else process.env.LINKSENSE_RUNNER_SHARED_SECRET = previousSecret;
      if (previousLeak === undefined) delete process.env.LINKSENSE_SANDBOX_TEST_LEAK;
      else process.env.LINKSENSE_SANDBOX_TEST_LEAK = previousLeak;
    });
    const fixture = await createChannelFixture({
      runtimeEnvironment: {
        PATH: process.env.PATH ?? "/usr/bin:/bin",
        LINKSENSE_USER_PYTHON_ROOT: "/safe-runtime",
      },
    });
    const sandbox = await fixture.connect();
    await symlink(path.join(fixture.root, "outside.txt"), path.join(fixture.workspace, "outside-link"));
    await symlink(fixture.root, path.join(fixture.workspace, "escape-dir"));
    await expect(sandbox.readTextFile({ path: "outside-link" })).rejects.toThrow(/symbolic links/u);
    await expect(
      sandbox.writeTextFile({ path: "escape-dir/pwned.txt", content: "nope" }),
    ).rejects.toThrow(/symbolic links/u);

    const child = await sandbox.spawn({
      command:
        'printf \'%s|%s|%s|%s|%s\' "${LINKSENSE_RUNNER_SHARED_SECRET-}" "${LINKSENSE_SANDBOX_TEST_LEAK-}" "$LINKSENSE_USER_PYTHON_ROOT" "$SANDBOX_EXPLICIT" "$HOME"',
      env: { SANDBOX_EXPLICIT: "ok" },
    });
    const [stdout, stderr, exit] = await Promise.all([
      readAll(child.stdout),
      readAll(child.stderr),
      child.wait(),
    ]);
    expect(stderr).toBe("");
    expect(exit.exitCode).toBe(0);
    expect(stdout).toBe(`||/safe-runtime|ok|${fixture.home}`);

    await sandbox.destroy();
    const reconnected = await fixture.connect(1);
    expect(await reconnected.stat({ path: "." })).not.toBeNull();

    fixture.updateScope({ runtimeGeneration: randomUUID() });
    const nextGeneration = await fixture.connect(1);
    expect(await nextGeneration.stat({ path: "." })).not.toBeNull();

    fixture.updateScope({ harness: "codex" });
    const codex = await fixture.connect(1);
    expect(await codex.stat({ path: "." })).not.toBeNull();
  }, 15_000);

  it("returns protocol errors instead of dropping the socket for oversized files and gateway requests", async () => {
    const fixture = await createChannelFixture();
    const sandbox = await fixture.connect();
    const tooLarge = 8 * 1024 * 1024 + 1;
    await writeFile(path.join(fixture.workspace, "large.bin"), Buffer.alloc(tooLarge));
    await expect(sandbox.readBinaryFile({ path: "large.bin" })).rejects.toThrow(
      /exceeds channel limit/u,
    );
    await expect(
      sandbox.writeBinaryFile({ path: "large-write.bin", content: new Uint8Array(tooLarge) }),
    ).rejects.toThrow(/exceeds channel limit/u);
    await expect(
      sandbox.gatewayRequest({
        path: "/v1/chat/completions",
        headers: {},
        body: new Uint8Array(tooLarge),
        onHead() {},
        onChunk() {},
      }),
    ).rejects.toThrow(/too large/u);
    expect((await sandbox.stat({ path: "large.bin" }))?.type).toBe("file");
  }, 15_000);

  it("accepts the per-owner supported secret passed to worker processes", async () => {
    const fixture = await createChannelFixture({ ownerScopedSecret: true });
    const rootSecret = "s".repeat(40);
    const derived = ownerWorkerSecret(fixture.ownerId, rootSecret, fixture.serviceSessionId);
    await expect(
      HarnessWorkerSandbox.connect(
        fixture.endpoint,
        fixture.headers(1, { authorization: `Bearer ${derived}` }),
        { sessionId: "derived-rejected" },
      ),
    ).rejects.toThrow();
    const sandbox = await HarnessWorkerSandbox.connect(
      fixture.endpoint,
      fixture.headers(1),
      { sessionId: "owner-scoped-secret" },
    );
    cleanups.push(() => sandbox.destroy());
    expect(sandbox).toBeDefined();
  });

});