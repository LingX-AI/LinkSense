import { mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createWorkspaceSandbox, gitBashPath, nativeWindowsPath, renderBashEnvPrelude } from "../src/workspace-sandbox.js";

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

  it("returns file search results without detaching a name that contains NEXT", async () => {
    const { root } = await fixture();
    const name = "NEXT-business-os-prd-july-22(1).md";
    await writeFile(join(root, name), "fixture");
    const servers: string[] = [];
    const sandbox = createWorkspaceSandbox(root, "Task workspace", "file-search", {
      devServer: {
        started(server) { servers.push(server.command); },
        output() {},
        exited() {},
      },
    });

    const result = await sandbox.run({ command: 'find . -iname "*NEXT-business-os*"' });
    expect(servers).toEqual([]);
    expect(result.exitCode).toBe(0);
    expect(result.stdout.trim()).toBe("./" + name);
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

  it("stops a detached development server after its shell leader exits", async () => {
    if (process.platform === "win32") return;
    const { root, sandbox } = await fixture();
    await writeFile(join(root, "package.json"), JSON.stringify({
      scripts: { dev: "node -e \"require('fs').writeFileSync('dev.pid', String(process.pid)); setInterval(() => {}, 1000)\"" },
    }));
    let started: { id: string; stop(): Promise<void> } | undefined;
    const detached = createWorkspaceSandbox(root, "Task workspace", "dev-server-leader-exit", {
      devServer: {
        started(server) { started = server; },
        output() {},
        exited() {},
      },
    });

    await expect(detached.run({ command: "npm run dev >/dev/null 2>&1 & disown" })).resolves.toMatchObject({ exitCode: 0 });
    let pid = 0;
    for (let attempt = 0; attempt < 100 && !pid; attempt++) {
      try {
        pid = Number((await readFile(join(root, "dev.pid"), "utf8")).trim());
      } catch {
        await new Promise(resolve => setTimeout(resolve, 20));
      }
    }
    expect(pid).toBeGreaterThan(0);
    await new Promise(resolve => setTimeout(resolve, 100));
    try {
      await started?.stop();
      let alive = true;
      for (let attempt = 0; attempt < 100 && alive; attempt++) {
        try {
          process.kill(pid, 0);
          await new Promise(resolve => setTimeout(resolve, 20));
        } catch (error) {
          alive = !(error instanceof Error && "code" in error && error.code === "ESRCH");
        }
      }
      expect(alive).toBe(false);
    } finally {
      try { process.kill(pid, "SIGKILL"); } catch {}
      await detached.stop();
      await sandbox.stop();
    }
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

  it("settles a command that exits while a background job keeps the output pipes open", async () => {
    const { sandbox } = await fixture();
    const started = Date.now();

    const result = await sandbox.run({ command: "sleep 10 & echo ready" });

    expect(result).toEqual({ exitCode: 0, stdout: "ready\n", stderr: "" });
    expect(Date.now() - started).toBeLessThan(2_000);
  });

  it("reaps background jobs left behind by a finished command", async () => {
    if (process.platform === "win32") return;
    const { sandbox } = await fixture();

    const result = await sandbox.run({ command: "sleep 30 & echo $!" });
    const pid = Number(result.stdout.trim());
    expect(pid).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 100));
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch (error) {
      alive = false;
      expect(error).toMatchObject({ code: "ESRCH" });
    }
    expect(alive).toBe(false);
  });

  it("times out a hung command with exit code 124 and a notice", async () => {
    const root = await mkdtemp(join(tmpdir(), "linksense-workspace-sandbox-"));
    roots.push(root);
    const sandbox = createWorkspaceSandbox(root, "Task workspace", "timeout-test", {
      commandTimeoutMs: 150,
    });
    const started = Date.now();

    const result = await sandbox.run({ command: "echo start; sleep 10" });

    expect(result.exitCode).toBe(124);
    expect(result.stdout).toBe("start\n");
    expect(result.stderr).toContain("timed out after 150ms");
    expect(Date.now() - started).toBeLessThan(2_000);
    await sandbox.stop();
  });

  it("preserves buffered stdout when many short commands exit immediately", async () => {
    const { sandbox } = await fixture();

    const results = await Promise.all(
      Array.from({ length: 24 }, (_, index) =>
        sandbox.run({ command: `printf '%s' 'probe-${index}-end'` })),
    );

    for (const [index, result] of results.entries()) {
      expect(result).toEqual({ exitCode: 0, stdout: `probe-${index}-end`, stderr: "" });
    }
  });

  it("does not time out long-lived protocol processes that request stdin", async () => {
    const root = await mkdtemp(join(tmpdir(), "linksense-workspace-sandbox-"));
    roots.push(root);
    const sandbox = createWorkspaceSandbox(root, "Task workspace", "stdin-test", {
      commandTimeoutMs: 80,
    });
    const child = await sandbox.spawn({ command: "sleep 0.25; echo alive", stdin: true });

    await expect(child.wait()).resolves.toEqual({ exitCode: 0 });
    await expect(new Response(child.stdout).text()).resolves.toBe("alive\n");
    await sandbox.stop();
  });

  it("bounds curl probes that omit a timeout even when a background job keeps the pipes open", async () => {
    const { sandbox } = await fixture();
    const server = createServer(() => {
      // Accept the connection but never respond, like a wedged local server.
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as { port: number };
    try {
      const started = Date.now();
      const result = await sandbox.run({
        command: `sleep 30 & curl -sS -o /dev/null http://127.0.0.1:${port}/; echo after`,
        env: { LINKSENSE_CURL_MAX_TIME: "1" },
      });

      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe("after\n");
      expect(result.stderr).toMatch(/timed out/iu);
      expect(Date.now() - started).toBeLessThan(4_000);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("reaps background jobs in nested bash shells that inherit BASH_ENV", async () => {
    if (process.platform === "win32") return;
    const { root, sandbox } = await fixture();
    const pidFile = join(root, "nested.pid");

    const result = await sandbox.run({
      command: [
        `/bin/bash -c 'sleep 30 & echo $! > "${pidFile}"'`,
        "sleep 0.2",
        `pid="$(cat "${pidFile}")"`,
        'if kill -0 "$pid" 2>/dev/null; then echo alive; else echo dead; fi',
      ].join("; "),
    });

    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("dead\n");
  });

  it("renders a prelude that sources an existing BASH_ENV and uses conversion-safe taskkill switches", () => {
    const original = "/opt/linksense/runtime/shell/linksense-bash-env.sh";
    const prelude = renderBashEnvPrelude(original);

    expect(prelude.startsWith(`if [ -r '${original}' ]; then . '${original}'; fi\n`)).toBe(true);
    expect(prelude).toContain('taskkill -F -T -PID "$winpid"');
    expect(prelude).not.toContain("taskkill //");
    expect(renderBashEnvPrelude().startsWith("__linksense_is_local_url() {")).toBe(true);
  });

  it("keeps a caller-provided BASH_ENV active while installing the sandbox prelude", async () => {
    const root = await mkdtemp(join(tmpdir(), "linksense-workspace-sandbox-"));
    roots.push(root);
    const managed = join(root, "managed-bash-env.sh");
    await writeFile(managed, "export LINKSENSE_PROBE_MANAGED=yes\n");
    const sandbox = createWorkspaceSandbox(root, "Task workspace", "bash-env-test", {
      toolEnvironment: { BASH_ENV: managed },
    });
    try {
      const result = await sandbox.run({
        command: 'echo "managed=${LINKSENSE_PROBE_MANAGED:-missing}"',
      });
      expect(result).toEqual({ exitCode: 0, stdout: "managed=yes\n", stderr: "" });
    } finally {
      await sandbox.stop();
    }
  });

  it("bounds a local curl probe that only sets --connect-timeout", async () => {
    const { sandbox } = await fixture();
    const server = createServer(() => {
      // Accept the connection but never respond, like a wedged local server.
    });
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    });
    const { port } = server.address() as { port: number };
    try {
      const started = Date.now();
      const result = await sandbox.run({
        command: `curl -sS --connect-timeout 5 -o /dev/null http://127.0.0.1:${port}/`,
        env: { LINKSENSE_CURL_MAX_TIME: "1" },
      });

      expect(result.exitCode).not.toBe(0);
      expect(result.stderr).toMatch(/timed out/iu);
      expect(Date.now() - started).toBeLessThan(4_000);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("only treats URL arguments whose host is local as local probes", async () => {
    const { sandbox } = await fixture();
    const result = await sandbox.run({
      command: [
        "for url in 'http://localhost:3000/x' 'http://127.0.0.1:9' 'https://[::1]:8443' 'http://localhost.evil.test/' 'http://example.com/?next=http://127.0.0.1'; do",
        'if __linksense_is_local_url "$url"; then echo local; else echo remote; fi;',
        "done",
      ].join(" "),
    });

    expect(result.stdout).toBe("local\nlocal\nlocal\nremote\nremote\n");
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
