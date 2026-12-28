import { randomUUID } from "node:crypto";
import {
  mkdtemp,
  rm,
  writeFile,
  mkdir,
  readFile,
  realpath,
  readdir,
  symlink,
  lstat,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  publicKnowledgeOutputLimit,
  type PublicKnowledgeRunnerInput,
} from "@linksense/shared";
import { harnessChildInputSchema, harnessNativeHistoryFile, type HarnessChildInput, type HarnessChildOutput } from "../src/harness/protocol.js";
import * as harnessRuntime from "../src/harness/runtime.js";
import * as codexVersion from "../src/codex/runtime-version.js";
import { PublicKnowledgeRuntime } from "../src/public-knowledge/runtime.js";
import { projectPublicKnowledgeProgress } from "../src/public-knowledge/progress.js";

type StreamControl = {
  emitText(text: string): void;
  finish(reason?: "stop" | "length"): void;
  signal: AbortSignal;
};

const control = vi.hoisted(() => ({
  start: vi.fn(),
  close: vi.fn(),
  release: vi.fn(),
  gateway: vi.fn(),
  spawn: vi.fn(),
  options: vi.fn(),
  prompt: vi.fn(),
  restore: vi.fn(),
  stream: null as null | ((session: StreamControl) => void),
  failStart: false,
}));
vi.mock("../src/model-gateway/model-gateway.js", () => ({
  ModelGateway: class {
    baseUrl = "http://127.0.0.1:1/v1";
    start = control.start;
    close = control.close;
    issueLease(options: unknown) {
      control.gateway(options);
      return {
        token: "a".repeat(43),
        release: control.release,
        setTurnCorrelation: vi.fn(),
      };
    }
  },
}));
vi.mock("../src/harness/runtime.js", async (original) => ({
  ...await original<object>(),
  spawnHarnessChild: (...args: Parameters<typeof harnessRuntime.spawnHarnessChild>) => {
    control.spawn(...args);
    const [, runtimeHome, signal] = args;
    const output = new PassThrough();
    let exit: (code: number | null) => void = () => undefined;
    const closed = new Promise<number | null>((resolve) => { exit = resolve; });
    const historyPath = join(runtimeHome, harnessNativeHistoryFile);
    const emit = (frame: HarnessChildOutput) => output.write(`${JSON.stringify(frame)}\n`);
    signal.addEventListener("abort", () => {
      output.end();
      exit(null);
    }, { once: true });
    return {
      output,
      closed,
      async send(raw: HarnessChildInput) {
        const frame = harnessChildInputSchema.parse(raw);
        if (frame.type === "open") {
          control.options(frame);
          if (control.failStart) {
            emit({ type: "failed" });
            output.end();
            exit(1);
            return;
          }
          if (frame.resumeFrom) control.restore(await readFile(historyPath, "utf8"));
          emit({ type: "ready" });
          return;
        }
        if (frame.type !== "prompt") throw new Error("Unexpected public fixture command");
        control.prompt(frame);
        const emitText = (delta: string) => { emit({ type: "text", delta }); };
        let completion: Promise<void> | undefined;
        const finish = (finishReason: "stop" | "length" = "stop") => {
          completion ??= writeFile(historyPath, `cursor ${control.prompt.mock.calls.length}`, { mode: 0o600 }).then(() => {
            if (signal.aborted) return;
            emit({
              type: "complete",
              finishReason,
              historyOnDisk: true,
              resumeFrom: {
                type: "resume-session",
                harnessId: "codex",
                specificationVersion: "harness-v2",
                data: { historyOnDisk: true },
              },
            });
            output.end();
            exit(0);
          });
        };
        if (control.stream) control.stream({ emitText, finish, signal });
        else {
          emitText("Evidence answer [1]");
          finish();
        }
        await completion;
      },
    };
  },
}));

let root: string;
beforeEach(async () => {
  vi.clearAllMocks();
  control.stream = null;
  control.failStart = false;
  root = await mkdtemp(join(tmpdir(), "linksense-public-runtime-unit-"));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});
function fixture(dataRoot = root, options?: Partial<ConstructorParameters<typeof PublicKnowledgeRuntime>[0]>) {
  const runtime = new PublicKnowledgeRuntime({
    root: dataRoot,
    logger: pino({ level: "silent" }),
    ...options,
  });
  const input: PublicKnowledgeRunnerInput = {
    applicationId: randomUUID(),
    conversationId: randomUUID(),
    operationId: randomUUID(),
    threadId: null,
    instructions: "Website knowledge only",
    inputText: "A question",
    model: "gpt-5.4",
    reasoningEffort: "minimal",
    provider: {
      revision: 1,
      baseUrl: "https://inference.example.test/v1",
      apiKey: "fixture-private-key",
      protocolMode: "native_responses",
      modelContextWindow: 150_000,
      modelAutoCompactTokenLimit: 125_000,
    },
  };
  return { runtime, input };
}
describe("public Vercel Harness durability", () => {
  it("rejects an invalid directory boundary for reads, starts, and interrupts", async () => {
    const { runtime, input } = fixture();
    const publicRoot = join(root, "public-knowledge");
    await writeFile(publicRoot, "fixture");

    await expect(runtime.result(input.applicationId, input.conversationId, input.operationId))
      .rejects.toThrow("invalid public knowledge directory");
    await expect(runtime.run(input)).rejects.toThrow("invalid public knowledge directory");
    await expect(runtime.interrupt(input.applicationId, input.conversationId, input.operationId))
      .rejects.toThrow("invalid public knowledge directory");
    expect(await readFile(publicRoot, "utf8")).toBe("fixture");
    expect(control.options).not.toHaveBeenCalled();
  });

  it("uses the configured root alias and interrupts an active V2 session", async () => {
    const target = join(root, "data");
    const link = join(root, "configured-data");
    await mkdir(target);
    await symlink(target, link, "dir");
    const { runtime, input } = fixture(link);
    const observe = () => runtime.result(input.applicationId, input.conversationId, input.operationId);
    expect(await observe()).toBeNull();
    expect(await readdir(target)).toEqual([]);

    control.stream = () => undefined;
    const task = runtime.run(input);
    await vi.waitFor(() => expect(control.prompt).toHaveBeenCalledOnce());
    expect(await observe()).toBeNull();
    await runtime.interrupt(input.applicationId, input.conversationId, input.operationId);
    expect((await task).status).toBe("interrupted");
    expect(await observe()).toMatchObject({ status: "interrupted" });
  });

  it("does not create a missing configured root when observing an operation", async () => {
    const dataRoot = join(root, "missing");
    const { runtime, input } = fixture(dataRoot);
    expect(await runtime.result(input.applicationId, input.conversationId, input.operationId)).toBeNull();
    await expect(lstat(dataRoot)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("rejects a symlink below a configured data root alias", async () => {
    const target = join(root, "data");
    const link = join(root, "configured-data");
    const fixtureDirectory = join(root, "fixture-directory");
    const { runtime, input } = fixture(link);
    await mkdir(join(target, "public-knowledge"), { recursive: true });
    await mkdir(fixtureDirectory);
    await symlink(target, link, "dir");
    await symlink(fixtureDirectory, join(target, "public-knowledge", input.applicationId), "dir");

    await expect(runtime.result(input.applicationId, input.conversationId, input.operationId))
      .rejects.toThrow("invalid public knowledge directory");
    await expect(runtime.run(input)).rejects.toThrow("invalid public knowledge directory");
    await expect(runtime.interrupt(input.applicationId, input.conversationId, input.operationId))
      .rejects.toThrow("invalid public knowledge directory");
    expect(await readdir(fixtureDirectory)).toEqual([]);
    expect(control.options).not.toHaveBeenCalled();
  });

  it("loads completed operations and honors a cancellation persisted before startup", async () => {
    const { runtime, input } = fixture();
    const directory = join(root, "public-knowledge", input.applicationId, input.conversationId);
    const completedOperation = randomUUID();
    const completedResult = {
      threadId: "persisted-thread",
      turnId: "persisted-turn",
      status: "completed",
      outputText: "Previously completed answer",
    };
    const cancellation = join(directory, `${input.operationId}.cancelled`);
    await mkdir(directory, { recursive: true });
    await Promise.all([
      writeFile(
        join(directory, `${completedOperation}.result.json`),
        JSON.stringify(completedResult),
      ),
      writeFile(cancellation, "cancelled", { mode: 0o640 }),
    ]);

    expect(await runtime.run({ ...input, operationId: completedOperation })).toEqual(completedResult);
    expect(control.options).not.toHaveBeenCalled();
    await runtime.interrupt(input.applicationId, input.conversationId, input.operationId);
    expect(await readFile(cancellation, "utf8")).toBe("cancelled");
    expect(await runtime.run(input)).toEqual({
      threadId: input.conversationId,
      turnId: null,
      status: "interrupted",
      outputText: "",
    });
    expect(control.prompt).not.toHaveBeenCalled();
  });

  it("bounds public previews without splitting an emoji or exposing internal ids", () => {
    const projected = projectPublicKnowledgeProgress(
      {
        method: "item/completed",
        params: {
          threadId: "private-thread",
          turnId: "private-turn",
          item: {
            id: "private-message",
            type: "agentMessage",
            phase: "final_answer",
            text: "a" + "🦄".repeat(publicKnowledgeOutputLimit / 2),
          },
        },
      },
      {
        conversationId: randomUUID(),
        operationId: randomUUID(),
        workspace: root,
        codexHome: root,
      },
    );
    const event = projected[0]?.params.notification;
    expect(event?.method).toBe("item/completed");
    if (
      event?.method !== "item/completed" ||
      event.params.item.type !== "agentMessage"
    ) throw new Error("expected a message preview");
    expect(event.params.item.text.length).toBeLessThanOrEqual(publicKnowledgeOutputLimit);
    expect(event.params.item.text.endsWith("🦄")).toBe(true);
    expect(JSON.stringify(projected)).not.toContain("private-message");
    expect(JSON.stringify(projected)).not.toContain("private-thread");
  });

  it("publishes only bounded answer deltas and a sanitized terminal event", async () => {
    const { runtime, input } = fixture();
    const publish = vi.fn(async () => undefined);
    control.stream = ({ emitText, finish }) => {
      emitText("Answer in progress");
      finish();
    };
    const result = await runtime.run(input, publish);
    expect(result).toMatchObject({
      status: "completed",
      outputText: "Answer in progress",
      threadId: input.conversationId,
      turnId: input.operationId,
    });
    const progress = JSON.stringify(publish.mock.calls);
    expect(progress).toContain("Answer in progress");
    expect(progress).toContain(input.conversationId);
    expect(progress).toContain(input.operationId);
  });

  it("writes only selected Skills into the workspace and denies built-in tools", async () => {
    const { runtime, input } = fixture();
    const skill = {
      id: randomUUID(),
      name: "answer-guide",
      markdown: "---\nname: answer-guide\ndescription: Guide answers\n---\nGUIDANCE_ONLY\n",
    };
    expect((await runtime.run({ ...input, skills: [skill] })).status).toBe("completed");
    const filename = await realpath(join(
      root,
      "public-knowledge",
      input.applicationId,
      input.conversationId,
      "home",
      "workspace",
      ".agents",
      "skills",
      skill.name,
      "SKILL.md",
    ));
    expect(await readFile(filename, "utf8")).toBe(skill.markdown);
    expect(control.options).toHaveBeenLastCalledWith(expect.objectContaining({
      disableBuiltinTools: true,
      validateWorkDirSkills: [skill.name],
      instructions: input.instructions,
      contextWindow: 150_000,
      modelAutoCompactTokenLimit: 125_000,
      toolEnvironment: {
        PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
      },
    }));
    expect(control.gateway).toHaveBeenCalledWith(expect.objectContaining({
      toolPolicy: "none",
    }));
    await runtime.run({
      ...input,
      operationId: randomUUID(),
      threadId: input.conversationId,
      skills: [],
    });
    await expect(readFile(filename)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("launches public Codex with the configured task identity and executable", async () => {
    const identity = { uid: process.getuid?.() || 1001, gid: process.getgid?.() || 1000 };
    const { runtime, input } = fixture(root, { processIdentity: identity, codexBin: "/example/bin/codex" });
    expect((await runtime.run(input)).status).toBe("completed");
    expect(control.spawn).toHaveBeenCalledWith(
      "codex",
      expect.any(String),
      expect.any(AbortSignal),
      identity,
      expect.stringContaining(input.conversationId),
      { PATH: `${dirname(process.execPath)}:/usr/bin:/bin` },
      "/example/bin/codex",
    );
  });

  it("fails once without a prompt when the public Codex executable has an incompatible version", async ({ onTestFinished }) => {
    const actual = await vi.importActual<typeof harnessRuntime>("../src/harness/runtime.js");
    const launch = vi.spyOn(harnessRuntime, "spawnHarnessChild").mockImplementationOnce(actual.spawnHarnessChild);
    const verify = vi.spyOn(codexVersion, "assertCodexRuntimeVersion").mockRejectedValue(new Error("Version mismatch"));
    onTestFinished(() => {
      launch.mockRestore();
      verify.mockRestore();
    });
    const { runtime, input } = fixture(root, { codexBin: process.execPath });
    const result = await runtime.run(input);
    expect(result.status).toBe("failed");
    expect(await runtime.run(input)).toEqual(result);
    expect(verify).toHaveBeenCalledExactlyOnceWith({
      command: process.execPath, environment: expect.objectContaining({ HOME: launch.mock.calls[0]?.[1] }),
    });
    expect(launch).toHaveBeenCalledOnce();
    expect(control.prompt).not.toHaveBeenCalled();
    expect(control.release).toHaveBeenCalledOnce();
    expect(control.close).toHaveBeenCalledOnce();
  });

  it.each(["", "Partial"])("keeps a public Codex checkpoint and reports limited output %j", async text => {
    const { runtime, input } = fixture();
    control.stream = ({ emitText, finish }) => {
      if (text) emitText(text);
      finish("length");
    };
    const result = await runtime.run(input);
    expect(result).toMatchObject({ status: "failed", outputText: text, errorCode: "AI_HARNESS_OUTPUT_LIMIT" });
    expect(await runtime.run(input)).toEqual(result);
    expect(control.prompt).toHaveBeenCalledOnce();
    control.stream = null;
    const next = await runtime.run({ ...input, threadId: input.conversationId, operationId: randomUUID() });
    expect(next.status).toBe("completed");
    expect(control.restore).toHaveBeenCalledWith("cursor 1");
    expect(control.prompt).toHaveBeenCalledTimes(2);
  });

  it("rejects a public stop without visible content", async () => {
    const { runtime, input } = fixture();
    control.stream = ({ finish }) => finish();
    expect(await runtime.run(input)).toMatchObject({ status: "failed", errorCode: "AI_HARNESS_NO_OUTPUT" });
  });

  it("persists a checkpoint and resumes it without replaying a completed operation", async () => {
    const { runtime, input } = fixture();
    const first = await runtime.run(input);
    expect(first).toMatchObject({ status: "completed", outputText: "Evidence answer [1]" });
    expect(await runtime.run(input)).toEqual(first);
    expect(control.prompt).toHaveBeenCalledOnce();
    expect(control.options.mock.calls[0]?.[0]).not.toHaveProperty("resumeFrom");

    await runtime.run({
      ...input,
      operationId: randomUUID(),
      threadId: input.conversationId,
    });
    expect(control.options).toHaveBeenLastCalledWith(expect.objectContaining({
      resumeFrom: {
        type: "resume-session",
        harnessId: "codex",
        specificationVersion: "harness-v2",
        data: { historyOnDisk: true },
      },
    }));
    expect(control.restore).toHaveBeenCalledWith("cursor 1");
    expect(runtime.size).toBe(0);
    expect(control.release).toHaveBeenCalledTimes(2);
  });

  it("seeds the first V2 turn from persisted text and keeps the existing public binding", async () => {
    const { runtime, input } = fixture();
    const directory = join(root, "public-knowledge", input.applicationId, input.conversationId);
    const legacyInput = {
      ...input,
      threadId: "old-native-thread",
      conversationHistory: '{"question":"Earlier question","answer":"Earlier answer"}',
    };
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, "thread.json"), JSON.stringify(legacyInput.threadId));

    expect(await runtime.run(legacyInput)).toMatchObject({
      status: "completed",
      threadId: legacyInput.threadId,
    });
    expect(control.prompt).toHaveBeenLastCalledWith(expect.objectContaining({
      text: expect.stringContaining("Earlier answer"),
    }));

    const followup = { ...legacyInput, operationId: randomUUID() };
    expect(await runtime.run(followup)).toMatchObject({
      status: "completed",
      threadId: legacyInput.threadId,
    });
    expect(control.prompt).toHaveBeenLastCalledWith(expect.objectContaining({
      text: expect.not.stringContaining("Earlier answer"),
    }));
  });

  it("restores the last completed checkpoint after the next operation loses its completion receipt", async () => {
    const { runtime, input } = fixture();
    await runtime.run(input);
    const second = { ...input, operationId: randomUUID(), threadId: input.conversationId };
    await runtime.run(second);
    await rm(join(root, "public-knowledge", input.applicationId, input.conversationId,
      `${second.operationId}.result.json`));

    expect((await runtime.run({ ...second, operationId: randomUUID() })).status).toBe("completed");
    expect(control.restore.mock.calls).toEqual([["cursor 1"], ["cursor 1"]]);
  });

  it("honors cancellation before startup without opening a V2 session", async () => {
    const { runtime, input } = fixture();
    await runtime.interrupt(input.applicationId, input.conversationId, input.operationId);
    expect((await runtime.run(input)).status).toBe("interrupted");
    expect(control.options).not.toHaveBeenCalled();
    expect(runtime.size).toBe(0);
  });

  it("persists startup failure and closes the gateway without replaying", async () => {
    const { runtime, input } = fixture();
    control.failStart = true;
    expect((await runtime.run(input)).status).toBe("failed");
    expect((await runtime.run(input)).status).toBe("failed");
    expect(control.close).toHaveBeenCalledOnce();
    expect(control.prompt).not.toHaveBeenCalled();
  });

  it("refuses an uncertain previously started operation instead of starting a replacement", async () => {
    const { runtime, input } = fixture();
    const directory = join(root, "public-knowledge", input.applicationId, input.conversationId);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, `${input.operationId}.started`), "started");
    await expect(runtime.run(input)).rejects.toMatchObject({ code: "EEXIST" });
    expect(control.options).not.toHaveBeenCalled();
  });

  it("observes an abandoned operation as failed after its V2 lock is gone", async () => {
    const { runtime, input } = fixture();
    const directory = join(root, "public-knowledge", input.applicationId, input.conversationId);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, `${input.operationId}.started`), "started");
    await writeFile(join(directory, "thread.json"), JSON.stringify(input.conversationId));
    const result = await runtime.result(input.applicationId, input.conversationId, input.operationId);
    expect(result).toEqual({
      threadId: input.conversationId,
      turnId: null,
      status: "failed",
      outputText: "",
    });
    expect(await runtime.run(input)).toEqual(result);
    expect(control.options).not.toHaveBeenCalled();
  });
});
