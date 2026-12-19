import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { expect, it, onTestFinished, vi } from "vitest";

import { readSessionHistory, writeSessionHistory } from "../src/session-history.js";

// Keep real file I/O on the host while exercising Windows relative paths in Linux CI.
vi.mock("node:path", async (importOriginal) => {
  const path = await importOriginal<typeof import("node:path")>();
  return { ...path, relative: path.win32.relative, sep: path.win32.sep };
});

it("round-trips a dated Windows Codex transcript without accepting backslashes in saved paths", async () => {
  const root = await mkdtemp(join(tmpdir(), "linksense-history-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const source = join(root, "original");
  const target = join(root, "restored");
  const history = join(root, "history");
  const directory = "2026/12/18";
  const file = directory + "/rollout.jsonl";
  await mkdir(join(source, directory), { recursive: true });
  await writeFile(join(source, file), "{}\n");
  const checkpoint = { runId: "fixture", data: {} };
  const receipt = {
    type: "resume-session", harnessId: "codex", specificationVersion: "harness-v2", data: { historyOnDisk: true },
  };

  await writeSessionHistory(history, checkpoint, source);
  await expect(readSessionHistory(receipt, "codex", history, target)).resolves.toEqual(checkpoint);
  expect(await readFile(join(target, file), "utf8")).toBe("{}\n");

  const saved = await readFile(history, "utf8");
  expect(saved).toContain(file);
  await writeFile(history, saved.replace(file, "..\\\\escape.jsonl"));
  await expect(readSessionHistory(receipt, "codex", history, target)).rejects.toMatchObject({ name: "ZodError" });
});
