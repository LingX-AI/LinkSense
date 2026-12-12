import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { createWorkspaceSandbox } from "../src/workspace-sandbox.js";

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
});
