import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createWorkspaceSandbox, gitBashPath, nativeWindowsPath } from "../src/workspace-sandbox.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "linksense-workspace-sandbox-"));
  roots.push(root);
  return { root, sandbox: createWorkspaceSandbox(root) };
}

describe("createWorkspaceSandbox", () => {
  it("records bounded text writes with the previous and new contents", async () => {
    const { root, sandbox } = await fixture();

    await sandbox.writeTextFile({ path: "notes/a.txt", content: "first\n" });
    expect(sandbox.drainFileChanges()).toEqual([
      { path: "notes/a.txt", operation: "add", after: "first\n" },
    ]);

    await sandbox.writeTextFile({ path: "notes/a.txt", content: "second\n" });
    expect(sandbox.drainFileChanges()).toEqual([
      { path: "notes/a.txt", operation: "update", before: "first\n", after: "second\n" },
    ]);

    await writeFile(join(root, "notes", "large.txt"), Buffer.alloc(512 * 1024 + 1, "x"));
    await sandbox.writeTextFile({ path: "notes/large.txt", content: "replacement\n" });
    expect(sandbox.drainFileChanges()).toEqual([
      { path: "notes/large.txt", operation: "update" },
    ]);
  });

  it("records only path and operation for sensitive files, including aliases", async () => {
    const { root, sandbox } = await fixture();
    await sandbox.writeTextFile({ path: ".env.local", content: "old=value" });
    await sandbox.writeTextFile({ path: ".env.local", content: "new=value" });
    await sandbox.writeTextFile({ path: "certs/private.pem", content: "fixture" });
    expect(sandbox.drainFileChanges()).toEqual([
      { path: ".env.local", operation: "add" },
      { path: ".env.local", operation: "update" },
      { path: "certs/private.pem", operation: "add" },
    ]);
    if (process.platform !== "win32") {
      await symlink(".env.local", join(root, "configuration.txt"));
      await sandbox.writeTextFile({ path: "configuration.txt", content: "through alias" });
      expect(sandbox.drainFileChanges()).toEqual([
        { path: "configuration.txt", operation: "update" },
      ]);
      expect(await readFile(join(root, ".env.local"), "utf8")).toBe("through alias");
    }
  });

  it("writes a file even when the host cannot read the old version", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const { root, sandbox } = await fixture();
    const path = join(root, "write-only.txt");
    await writeFile(path, "old", { mode: 0o200 });
    await expect(readFile(path, "utf8")).rejects.toMatchObject({ code: "EACCES" });

    await sandbox.writeTextFile({ path, content: "new" });
    expect(sandbox.drainFileChanges()).toEqual([{ path: "write-only.txt", operation: "update" }]);
  });

  it("omits previews above the combined byte limit or after the turn budget", async () => {
    const { root, sandbox } = await fixture();
    const version = "界".repeat(100 * 1024);
    await writeFile(join(root, "large.txt"), version);
    await sandbox.writeTextFile({ path: "large.txt", content: version });
    expect(sandbox.drainFileChanges()).toEqual([{ path: "large.txt", operation: "update" }]);

    const content = "x".repeat(512 * 1024);
    await sandbox.writeTextFile({ path: "at-limit.txt", content });
    expect(sandbox.drainFileChanges()).toEqual([{ path: "at-limit.txt", operation: "add", after: content }]);
    await sandbox.writeTextFile({ path: "next.txt", content: "new" });
    expect(sandbox.drainFileChanges()).toEqual([{ path: "next.txt", operation: "add" }]);
  });

  it("round trips Windows paths through the harness POSIX workspace without shell interpolation", () => {
    const folder = "D:\\Link Sense\\项目 (1)\\$data";
    expect(gitBashPath(folder)).toBe("/d/Link Sense/项目 (1)/$data");
    expect(nativeWindowsPath(gitBashPath(folder))).toBe(folder);
    expect(nativeWindowsPath("notes/file")).toBe("notes/file");
    expect(nativeWindowsPath("C:\\home")).toBe("C:\\home");
    expect(gitBashPath("C:/dev/home")).toBe("/c/dev/home");
  });

  it("shares the harness HOME and working directory between Bash and native file operations", async () => {
    const { root } = await fixture();
    const home = join(root, "session home");
    const sandbox = createWorkspaceSandbox(root, "Workspace", "session", { processEnvironment: { HOME: home } });
    const result = await sandbox.run({
      command: 'mkdir -p "$HOME" && printf "%s" "$HOME"',
      workingDirectory: sandbox.defaultWorkingDirectory,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/^\//u);
    await sandbox.writeTextFile({ path: `${result.stdout}/marker`, content: "ready" });
    expect(await readFile(join(home, "marker"), "utf8")).toBe("ready");
  });

  it("writes, reads, inspects, and deletes files relative to the workspace", async () => {
    const { root, sandbox } = await fixture();

    await sandbox.writeTextFile({ path: "notes/a.txt", content: "first\nsecond\n" });
    expect(await readFile(join(root, "notes", "a.txt"), "utf8")).toBe("first\nsecond\n");
    expect(await sandbox.readTextFile({ path: "notes/a.txt" })).toBe("first\nsecond\n");
    expect(await sandbox.readTextFile({ path: "notes/a.txt", startLine: 2, endLine: 2 })).toBe("second");
    expect(await sandbox.readBinaryFile({ path: "notes/a.txt" })).toEqual(new TextEncoder().encode("first\nsecond\n"));
    expect(await sandbox.stat({ path: "notes/a.txt" })).toEqual({ type: "file", size: 13 });
    expect(await sandbox.listDirectory({ path: "notes" })).toEqual([{ name: "a.txt", type: "file" }]);

    await sandbox.writeBinaryFile({ path: "notes/b.bin", content: new Uint8Array([1, 2, 3]) });
    expect(await sandbox.listDirectory({ path: "notes" })).toEqual(expect.arrayContaining([
      { name: "a.txt", type: "file" },
      { name: "b.bin", type: "file" },
    ]));

    expect(await sandbox.deleteFile({ path: "notes/a.txt" })).toBe(true);
    expect(await sandbox.deleteFile({ path: "notes/a.txt" })).toBe(false);
  });

  it("resolves a missing path to null instead of rejecting", async () => {
    const { sandbox } = await fixture();

    // Adapters list optional resource directories, so a missing directory is
    // an expected result rather than a failure.
    expect(await sandbox.listDirectory({ path: ".agents/skills" })).toBeNull();
    expect(await sandbox.readTextFile({ path: "absent.txt" })).toBeNull();
    expect(await sandbox.readBinaryFile({ path: "absent.txt" })).toBeNull();
    expect(await sandbox.stat({ path: "absent.txt" })).toBeNull();
    expect(await sandbox.readFile({ path: "absent.txt" })).toBeNull();
  });

  it("runs commands in the workspace and merges the caller's environment", async () => {
    const { root, sandbox } = await fixture();
    await writeFile(join(root, "input.txt"), "from the workspace", { mode: 0o600 });

    const result = await sandbox.run({
      command: 'cat input.txt && printf "%s" "$SANDBOX_FIXTURE"',
      env: { SANDBOX_FIXTURE: "merged" },
    });
    expect(result).toEqual({ exitCode: 0, stdout: "from the workspacemerged", stderr: "" });

    const failed = await sandbox.run({ command: "exit 3" });
    expect(failed.exitCode).toBe(3);
  });

  it("runs a command from an explicit working directory", async () => {
    const { root, sandbox } = await fixture();
    await sandbox.writeTextFile({ path: "nested/state.txt", content: "nested" });

    const result = await sandbox.run({ command: "cat state.txt", workingDirectory: "nested" });
    expect(result.stdout).toBe("nested");
    expect(await readFile(join(root, "nested", "state.txt"), "utf8")).toBe("nested");
  });

  it("drains both command pipes while keeping bounded, valid UTF-8 tails", async () => {
    const { sandbox } = await fixture();
    const limit = 1024 * 1024;
    const result = await sandbox.run({
      command: [
        "printf 'stdout-prefix🚀'",
        `head -c ${limit - 5} /dev/zero | tr '\\000' A`,
        "printf '\\345'",
        "sleep 0.01",
        "printf '\\260\\276'",
        "printf 'stderr-prefix' >&2",
        `head -c ${limit} /dev/zero | tr '\\000' B >&2`,
        "printf 'stderr-tail' >&2",
        "exit 7",
      ].join("\n"),
    });

    expect(result.exitCode).toBe(7);
    expect(Buffer.byteLength(result.stdout, "utf8")).toBe(limit - 2);
    expect(result.stdout.startsWith("A")).toBe(true);
    expect(result.stdout.endsWith("尾")).toBe(true);
    expect(result.stdout.includes("\ufffd")).toBe(false);
    expect(Buffer.byteLength(result.stderr, "utf8")).toBe(limit);
    expect(result.stderr.startsWith("B")).toBe(true);
    expect(result.stderr.endsWith("stderr-tail")).toBe(true);
  });

  it("reports a signal-terminated command as a nonzero exit", async () => {
    const { sandbox } = await fixture();

    const command = 'kill -TERM "$$"';
    await expect(sandbox.run({ command })).resolves.toMatchObject({ exitCode: 143 });
    const child = await sandbox.spawn({ command });
    await expect(child.wait()).resolves.toEqual({ exitCode: 143 });
  });

  it("detaches development servers and stops them through the observer", async () => {
    const { root, sandbox } = await fixture();
    await writeFile(join(root, "package.json"), JSON.stringify({
      scripts: { dev: "node -e \\\"setInterval(() => {}, 1000)\\\"" },
    }));
    let started: { id: string; stop(): Promise<void> } | undefined;
    let exited: Promise<number> | undefined;
    let resolveExit: ((code: number) => void) | undefined;
    exited = new Promise(resolve => { resolveExit = resolve; });
    const detached = createWorkspaceSandbox(root, "Task workspace", "dev-server-test", {
      devServer: {
        started(server) { started = server; },
        output() {},
        exited(_id, code) { resolveExit?.(code); },
      },
    });

    const result = await detached.run({ command: "npm run dev" });
    expect(result.exitCode).toBe(0);
    expect(started?.id).toBeTruthy();
    await started?.stop();
    await expect(exited).resolves.toBeGreaterThan(0);
  });

  it("kills a running command when its abort signal fires", async () => {
    const { sandbox } = await fixture();
    const abort = new AbortController();
    const child = await sandbox.spawn({ command: "sleep 30", abortSignal: abort.signal });
    abort.abort();

    await expect(child.wait()).rejects.toThrow();
  });

  it("settles a cancelled command even when a grandchild keeps the output pipes open", async () => {
    const { sandbox } = await fixture();
    const abort = new AbortController();
    const child = await sandbox.spawn({
      command: "sleep 10 & printf 'ready\\n'; wait",
      abortSignal: abort.signal,
    });
    const stdout = child.stdout.getReader();
    try {
      expect(new TextDecoder().decode((await stdout.read()).value)).toBe("ready\n");

      abort.abort();

      await expect(child.wait()).rejects.toBe(abort.signal.reason);
      await expect(stdout.read()).resolves.toMatchObject({ done: true });
    } finally {
      abort.abort();
      stdout.releaseLock();
    }
  });

  it("rejects a path containing a NUL byte", async () => {
    const { sandbox } = await fixture();

    await expect(sandbox.readTextFile({ path: "a\0b" })).rejects.toThrow("NUL byte");
  });

  it("does not derive a transformation proxy target from the command environment", async () => {
    const { sandbox } = await fixture();
    await sandbox.addRequestTransformations([{
      match: { host: "127.0.0.1" },
      transform: { headers: { "x-fixture": "test" } },
    }]);
    await expect(sandbox.run({
      command: "true",
      env: { ANTHROPIC_BASE_URL: "http://example.invalid" },
    })).rejects.toThrow("model gateway");
    await sandbox.stop();
  });

  it("rewrites credentials for a loopback model gateway without exposing them to the process", async () => {
    const { root } = await fixture();
    let receivedAuthorization: string | undefined;
    let receivedPath: string | undefined;
    let requests = 0;
    const server = createServer((request, response) => {
      requests += 1;
      receivedAuthorization = request.headers.authorization;
      receivedPath = request.url;
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("proxied");
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === "string") throw new Error("Fixture has no TCP port");
      const sandbox = createWorkspaceSandbox(root, "Task workspace", "claude", {
        modelGatewayBaseUrl: `http://127.0.0.1:${address.port}/v1`,
      });
      await sandbox.addRequestTransformations([{
        match: {
          host: "127.0.0.1",
          path: { startsWith: "/v1" },
          headers: [{
            key: { exact: "authorization" },
            value: { exact: "Bearer placeholder" },
          }],
        },
        transform: {
          headers: { Authorization: "Bearer actual-secret" },
        },
      }]);
      const script = [
        `fetch(process.env.ANTHROPIC_BASE_URL + "/v1/messages", {`,
        `  method: "POST",`,
        `  headers: { authorization: "Bearer placeholder" },`,
        `  body: "{}"`,
        `}).then(async (response) => console.log(await response.text()))`,
      ].join(" ");
      const result = await sandbox.run({
        command: `node -e ${JSON.stringify(script)}`,
        env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}` },
      });
      expect(result).toEqual({ exitCode: 0, stdout: "proxied\n", stderr: "" });
      expect(receivedPath).toBe("/v1/messages");
      expect(receivedAuthorization).toBe("Bearer actual-secret");
      const beforeBlocked = requests;
      const blocked = await sandbox.run({
        command: `node -e ${JSON.stringify([
          `const http = require("node:http");`,
          `const target = new URL(process.env.ANTHROPIC_BASE_URL);`,
          `const request = http.request({`,
          `  hostname: target.hostname, port: target.port, path: "//example.invalid/v1/messages", method: "POST"`,
          `}, (response) => { console.log(response.statusCode); response.resume(); });`,
          `request.end();`,
        ].join(" "))}`,
        env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${address.port}` },
      });
      expect(blocked.stdout.trim()).toBe("400");
      expect(requests).toBe(beforeBlocked);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("rewrites an embedded command-line provider URL for Codex", async () => {
    const root = await mkdtemp(join(tmpdir(), "linksense-workspace-sandbox-"));
    roots.push(root);
    const server = createServer((request, response) => {
      expect(request.url).toBe("/v1/responses");
      expect(request.headers.authorization).toBe("Bearer actual-secret");
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("proxied");
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    try {
      const address = server.address();
      if (!address || typeof address === "string") {
        throw new Error("Fixture has no TCP port");
      }
      const baseUrl = `http://127.0.0.1:${address.port}/v1`;
      const sandbox = createWorkspaceSandbox(root, "Task workspace", "codex", {
        modelGatewayBaseUrl: baseUrl,
      });
      await sandbox.addRequestTransformations([{
        match: {
          host: "127.0.0.1",
          path: { startsWith: "/v1/responses" },
          headers: [{
            key: { exact: "authorization" },
            value: { exact: "Bearer placeholder" },
          }],
        },
        transform: { headers: { Authorization: "Bearer actual-secret" } },
      }]);
      const script = `fetch(${JSON.stringify(`${baseUrl}/responses`)}, { headers: { authorization: "Bearer placeholder" } }).then(async (response) => console.log(await response.text()))`;
      await expect(sandbox.run({
        command: `node -e ${JSON.stringify(script)}`,
      })).resolves.toEqual({
        exitCode: 0,
        stdout: "proxied\n",
        stderr: "",
      });
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});
