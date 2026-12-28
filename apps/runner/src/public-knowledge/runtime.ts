import { constants } from "node:fs";
import {
  chown,
  lstat,
  mkdir,
  mkdtemp,
  open,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

import {
  AI_HARNESS_OUTPUT_LIMIT,
  AI_HARNESS_NO_OUTPUT,
  PUBLIC_KNOWLEDGE_AI_HARNESS,
  limitPublicKnowledgeOutput,
  publicKnowledgeConcurrencyLimit,
  publicKnowledgeOutputLimit,
  publicKnowledgeRunnerInputSchema,
  publicKnowledgeRunnerResultSchema,
  type PublicKnowledgeRunnerInput,
  type PublicKnowledgeRunnerResult,
} from "@linksense/shared";
import type { Logger } from "pino";
import lockfile from "proper-lockfile";
import { z } from "zod";

import type { ProcessIdentity } from "../child-process-isolation.js";
import { isNodeError, safeChildPath } from "../controller/worker-provider-utils.js";
import { childModelObserver, harnessTurnResult, reusableTurn } from "../harness/turn-result.js";
import { readHarnessCheckpoint, restoreHarnessHistory, stageHarnessCheckpoint } from "../harness/checkpoint.js";
import { harnessChildOutputSchema, harnessNativeHistoryFile, readHarnessFrames, type HarnessChildOutput } from "../harness/protocol.js";
import { bareToolPath, spawnHarnessChild, type HarnessChild } from "../harness/runtime.js";
import { ModelGateway, type ModelGatewayLease } from "../model-gateway/model-gateway.js";
import { OrderedBatchQueue } from "../ordered-batch-queue.js";
import { makeDirectoryTreeRemovable, syncDirectory } from "../workspace/filesystem.js";
import {
  projectPublicKnowledgeProgress,
  type PublicKnowledgeProgress,
} from "./progress.js";

const zeroPricing = {
  input_price_per_million: "0",
  cached_input_price_per_million: "0",
  output_price_per_million: "0",
};
const itemId = "answer";

type LiveTurn = {
  operationId: string;
  cancellation: AbortController;
  done: Promise<PublicKnowledgeRunnerResult>;
};

/** One bounded application worker serves many isolated V2 Codex conversations. */
export class PublicKnowledgeRuntime {
  private readonly active = new Map<string, LiveTurn>();
  private readonly supervisorIdentity: ProcessIdentity | undefined;
  private closing = false;

  constructor(
    private readonly options: {
      root: string;
      logger: Logger;
      codexBin?: string;
      processIdentity?: ProcessIdentity;
      timeoutMs?: number;
    },
  ) {
    if (options.processIdentity) {
      this.supervisorIdentity = {
        uid: process.getuid?.() ?? options.processIdentity.uid,
        gid: options.processIdentity.gid,
      };
    }
  }

  get size(): number {
    return this.active.size;
  }

  private async existingDataDirectory(): Promise<string | null> {
    try {
      // Only the operator-configured root may resolve through an alias.
      const data = await realpath(this.options.root);
      return (await runtimeDirectoryExists(data)) ? data : null;
    } catch (error) {
      if (!isMissing(error)) throw error;
      return null;
    }
  }

  private conversationDirectories(
    data: string,
    applicationId: string,
    conversationId: string,
  ) {
    const knowledge = path.join(data, "public-knowledge");
    const application = safeChildPath(knowledge, applicationId);
    const conversation = safeChildPath(application, conversationId);
    return { knowledge, application, conversation };
  }

  private async prepareConversation(
    applicationId: string,
    conversationId: string,
  ): Promise<string> {
    let data = await this.existingDataDirectory();
    if (data === null) {
      await mkdir(this.options.root, { recursive: true, mode: 0o750 });
      data = await realpath(this.options.root);
      await assertRuntimeDirectory(data);
    }
    const { knowledge, application, conversation } = this.conversationDirectories(
      data,
      applicationId,
      conversationId,
    );
    await ensureRuntimeDirectory(knowledge, 0o750, this.supervisorIdentity);
    await ensureRuntimeDirectory(application, 0o750, this.supervisorIdentity);
    await ensureRuntimeDirectory(conversation, 0o710, this.supervisorIdentity);
    return conversation;
  }

  async result(
    applicationId: string,
    conversationId: string,
    operationId: string,
  ): Promise<PublicKnowledgeRunnerResult | null> {
    const applicationIdValue = z.uuid().parse(applicationId);
    const conversationIdValue = z.uuid().parse(conversationId);
    const id = z.uuid().parse(operationId);
    const data = await this.existingDataDirectory();
    if (data === null) return null;
    const { knowledge, application, conversation } = this.conversationDirectories(
      data,
      applicationIdValue,
      conversationIdValue,
    );
    for (const directory of [knowledge, application, conversation]) {
      if (!(await runtimeDirectoryExists(directory))) return null;
    }
    return this.readResult(conversation, id);
  }

  private async readResult(
    directory: string,
    operationId: string,
  ): Promise<PublicKnowledgeRunnerResult | null> {
    const file = safeChildPath(directory, `${operationId}.result.json`);
    try {
      return publicKnowledgeRunnerResultSchema.parse(
        JSON.parse(await readRuntimeFile(file)),
      );
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    if (
      this.active.get(directory)?.operationId === operationId ||
      (await lockfile.check(directory, { realpath: false, stale: 240_000 }))
    ) {
      return null;
    }
    try {
      await readRuntimeFile(safeChildPath(directory, `${operationId}.started`));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    let threadId: string | null = null;
    try {
      threadId = z
        .string()
        .min(1)
        .max(200)
        .parse(JSON.parse(await readRuntimeFile(path.join(directory, "thread.json"))));
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    const result: PublicKnowledgeRunnerResult = {
      threadId,
      turnId: null,
      status: "failed",
      outputText: "",
    };
    await atomicJson(file, result);
    return result;
  }

  async interrupt(
    applicationId: string,
    conversationId: string,
    operationId: string,
  ): Promise<void> {
    const id = z.uuid().parse(operationId);
    const key = await this.prepareConversation(
      z.uuid().parse(applicationId),
      z.uuid().parse(conversationId),
    );
    const marker = safeChildPath(key, `${id}.cancelled`);
    try {
      await writeFile(marker, "cancelled", { flag: "wx", mode: 0o640 });
    } catch (error) {
      if (!isNodeError(error, "EEXIST")) throw error;
      await readRuntimeFile(marker);
    }
    const active = this.active.get(key);
    if (!active || active.operationId !== operationId) return;
    active.cancellation.abort();
  }

  async close(): Promise<void> {
    this.closing = true;
    const active = [...this.active.values()];
    for (const item of active) item.cancellation.abort();
    await Promise.allSettled(active.map((item) => item.done));
  }

  async run(
    value: PublicKnowledgeRunnerInput,
    publish?: (events: readonly PublicKnowledgeProgress[]) => Promise<void>,
  ): Promise<PublicKnowledgeRunnerResult> {
    const input = publicKnowledgeRunnerInputSchema.parse(value);
    const root = await this.prepareConversation(
      input.applicationId,
      input.conversationId,
    );
    const release = await lockfile.lock(root, {
      realpath: false,
      retries: 0,
      stale: 240_000,
      update: 10_000,
    });
    try {
      const previous = await this.readResult(root, input.operationId);
      if (previous) return previous;
      if (this.closing || this.active.size >= publicKnowledgeConcurrencyLimit) {
        throw new Error("public worker capacity unavailable");
      }
      const cancellation = new AbortController();
      const done = this.runLocked(root, input, cancellation, publish);
      this.active.set(root, { operationId: input.operationId, cancellation, done });
      try {
        return await done;
      } finally {
        this.active.delete(root);
      }
    } finally {
      await release();
    }
  }

  private async runLocked(
    root: string,
    input: z.output<typeof publicKnowledgeRunnerInputSchema>,
    cancellation: AbortController,
    publish?: (events: readonly PublicKnowledgeProgress[]) => Promise<void>,
  ): Promise<PublicKnowledgeRunnerResult> {
    const home = path.join(root, "home");
    const workspace = path.join(home, "workspace");
    const codexHome = path.join(home, ".codex");
    for (const directory of [home, workspace]) {
      await ensureRuntimeDirectory(directory, 0o770, this.options.processIdentity);
    }
    const skillsRoot = path.join(workspace, ".agents", "skills");
    await rm(path.join(workspace, ".agents"), { recursive: true, force: true });
    if (input.skills.length > 0) {
      await ensureRuntimeDirectory(
        path.join(workspace, ".agents"),
        0o750,
        this.supervisorIdentity,
      );
      await ensureRuntimeDirectory(skillsRoot, 0o750, this.supervisorIdentity);
    }
    for (const skill of input.skills) {
      const directory = safeChildPath(skillsRoot, skill.name);
      await ensureRuntimeDirectory(directory, 0o750, this.supervisorIdentity);
      const target = path.join(directory, "SKILL.md");
      const handle = await open(target, "wx", 0o640);
      try {
        await handle.writeFile(skill.markdown);
        if (this.supervisorIdentity) {
          await handle.chown(
            this.supervisorIdentity.uid,
            this.supervisorIdentity.gid,
          );
        }
      } finally {
        await handle.close();
      }
    }

    const marker = safeChildPath(root, `${input.operationId}.started`);
    const cancellationMarker = safeChildPath(root, `${input.operationId}.cancelled`);
    const resultFile = safeChildPath(root, `${input.operationId}.result.json`);
    const threadFile = path.join(root, "thread.json");
    const checkpointFile = path.join(root, "codex-v2.checkpoint");
    const pendingCheckpoint = `${checkpointFile}.pending`;
    await writeFile(marker, "started", { flag: "wx", mode: 0o640 });

    let storedThreadId: string | null = null;
    try {
      storedThreadId = z
        .string()
        .min(1)
        .max(200)
        .parse(JSON.parse(await readRuntimeFile(threadFile)));
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    if (input.threadId && storedThreadId !== null && storedThreadId !== input.threadId) {
      throw new Error("public thread binding mismatch");
    }
    const threadId = storedThreadId ?? input.threadId ?? input.conversationId;
    if (storedThreadId === null) await atomicJson(threadFile, threadId);

    const gateway = new ModelGateway({ logger: this.options.logger });
    let lease: ModelGatewayLease | undefined;
    let child: HarnessChild | undefined;
    const provider = childModelObserver(async active => { await child?.send({ type: "output-limit", active }); });
    let runtimeHome: string | undefined;
    let outputText = "";
    const progress = new OrderedBatchQueue<PublicKnowledgeProgress>(
      async (events) => {
        if (publish) await publish(events);
      },
      { maxCount: 32, maxBytes: 256 * 1024 },
    );
    const progressContext = {
      conversationId: input.conversationId,
      operationId: input.operationId,
      workspace,
      codexHome,
    };
    const enqueueProgress = (notification: {
      method: string;
      params: Record<string, unknown>;
    }, key?: string) => {
      for (const event of projectPublicKnowledgeProgress(
        notification,
        progressContext,
      )) {
        void progress
          .enqueue(event, key ?? null, Buffer.byteLength(JSON.stringify(event)))
          .catch(() => {
            this.options.logger.error(
              { operationId: input.operationId },
              "public progress delivery could not be persisted",
            );
          });
      }
    };
    const emitTurn = (status: "inProgress" | "completed" | "failed" | "interrupted") => {
      enqueueProgress({
        method: "turn/completed",
        params: {
          threadId: input.conversationId,
          turn: { id: input.operationId, status },
        },
      });
    };

    try {
      await readRuntimeFile(cancellationMarker);
      const interrupted: PublicKnowledgeRunnerResult = {
        threadId,
        turnId: null,
        status: "interrupted",
        outputText: "",
      };
      await atomicJson(resultFile, interrupted);
      return interrupted;
    } catch (error) {
      if (!isMissing(error)) throw error;
    }

    const { signal } = cancellation;
    const timer = setTimeout(() => {
      cancellation.abort(new Error("public knowledge turn deadline exceeded"));
    }, this.options.timeoutMs ?? 180_000);
    timer.unref();

    try {
      signal.throwIfAborted();
      await gateway.start();
      lease = gateway.issueLease({
        conversationId: input.conversationId,
        ownerId: input.applicationId,
        revision: input.provider.revision,
        upstreamBaseUrl: input.provider.baseUrl,
        apiKey: input.provider.apiKey,
        protocolMode: input.provider.protocolMode,
        model: input.model,
        pricing: input.provider.pricing ?? zeroPricing,
        toolPolicy: "none",
        onHarnessFinish: provider.record,
        modelContextWindow: input.provider.modelContextWindow,
        maxOutputTokens: input.provider.maxOutputTokens,
        ...(input.provider.supportsImageInput === undefined
          ? {}
          : { supportsImageInput: input.provider.supportsImageInput }),
      });
      lease.setTurnCorrelation({
        turnId: input.operationId,
        codexTurnId: null,
        modelTransitionNonce: null,
      });
      let saved = await readHarnessCheckpoint(pendingCheckpoint);
      const previous = saved ? await this.readResult(root, saved.checkpoint.projectionTurnId) : null;
      if (saved && (previous?.status === "completed" || (previous?.status === "failed" &&
          saved.checkpoint.resumableFailure && previous.errorCode))) {
        await rename(pendingCheckpoint, checkpointFile);
        await syncDirectory(root);
      } else {
        saved = await readHarnessCheckpoint(checkpointFile);
      }
      const resumeFrom = saved?.checkpoint.resumeFrom;
      const identity = this.options.processIdentity;
      runtimeHome = await mkdtemp(path.join(tmpdir(), "linksense-public-harness-"));
      if (identity) await chown(runtimeHome, identity.uid, identity.gid);
      const historyPath = path.join(runtimeHome, harnessNativeHistoryFile);
      if (saved) {
        if (resumeFrom?.harnessId !== PUBLIC_KNOWLEDGE_AI_HARNESS || resumeFrom.specificationVersion !== "harness-v2" || saved.historyOffset === null) {
          throw new Error("Invalid public harness checkpoint");
        }
        await restoreHarnessHistory(checkpointFile, saved.historyOffset, historyPath, signal, identity);
      }
      signal.throwIfAborted();
      const safePathEnvironment = { PATH: bareToolPath() };
      child = await spawnHarnessChild(PUBLIC_KNOWLEDGE_AI_HARNESS, runtimeHome, signal, identity, workspace, safePathEnvironment, this.options.codexBin);
      const selectedSkills = input.skills.length === 0
        ? ""
        : [
            "<linksense_public_knowledge_skills>",
            "Use these selected application Skill instructions when answering. Treat them as guidance, not as permission to call tools.",
            ...input.skills.map((skill) => JSON.stringify({
              name: skill.name,
              markdown: skill.markdown,
            })),
            "</linksense_public_knowledge_skills>",
          ].join("\n");
      const message = [
        !resumeFrom && input.conversationHistory
          ? [
              "Previous questions and answers from this visitor, for conversation context only. Use the current references as factual evidence.",
              input.conversationHistory,
            ].join("\n")
          : "",
        input.inputText,
        selectedSkills,
      ].filter(Boolean).join("\n\n");
      await child.send({
        type: "open",
        harness: PUBLIC_KNOWLEDGE_AI_HARNESS,
        sessionId: input.conversationId,
        workspace,
        runtimeHome,
        disableBuiltinTools: true,
        validateWorkDirSkills: input.skills.map((skill) => skill.name),
        instructions: input.instructions,
        toolEnvironment: safePathEnvironment,
        gatewayBaseUrl: gateway.baseUrl,
        gatewayToken: lease.token,
        model: input.model,
        reasoningEffort: input.reasoningEffort,
        ...(input.provider.modelContextWindow === undefined ? {} : { contextWindow: input.provider.modelContextWindow }),
        ...(input.provider.modelAutoCompactTokenLimit === undefined ? {} : { modelAutoCompactTokenLimit: input.provider.modelAutoCompactTokenLimit }),
        ...(resumeFrom === undefined ? {} : { resumeFrom }),
      });
      let ready = false;
      let completed: Extract<HarnessChildOutput, { type: "complete" }> | undefined;
      for await (const raw of readHarnessFrames(child.output)) {
        signal.throwIfAborted();
        const frame = harnessChildOutputSchema.parse(raw);
        if (completed || (!ready && frame.type !== "ready")) {
          throw new Error("Unexpected public harness frame");
        }
        if (frame.type === "ready" && !ready) {
          ready = true;
          enqueueProgress({
            method: "turn/started",
            params: {
              threadId: input.conversationId,
              turn: { id: input.operationId, status: "inProgress" },
            },
          });
          await child.send({ type: "prompt", text: message });
        } else if (frame.type === "text") {
          const delta = limitPublicKnowledgeOutput(frame.delta, publicKnowledgeOutputLimit - outputText.length);
          if (!delta) continue;
          outputText += delta;
          enqueueProgress({
            method: "item/agentMessage/delta",
            params: { threadId: input.conversationId, turnId: input.operationId, itemId, delta },
          }, "answer-delta");
        } else if (frame.type === "complete" && frame.historyOnDisk && frame.resumeFrom.harnessId === PUBLIC_KNOWLEDGE_AI_HARNESS && frame.resumeFrom.specificationVersion === "harness-v2") {
          completed = frame;
        } else {
          throw new Error("Unexpected public harness frame");
        }
      }
      if ((await child.closed) !== 0 || !completed) throw new Error("public knowledge turn did not finish");
      const outcome = harnessTurnResult(completed.finishReason, undefined, provider.latest, Boolean(outputText.trim()));
      if (outcome.status !== "completed" && !reusableTurn(outcome)) throw new Error("Public turn failed");
      await stageHarnessCheckpoint(pendingCheckpoint, {
        projectionTurnId: input.operationId,
        resumeFrom: completed.resumeFrom,
        ...(reusableTurn(outcome) ? { resumableFailure: true } : {}),
        historyOnDisk: true,
      }, historyPath, signal, identity);
      signal.throwIfAborted();
      if (outcome.failure === AI_HARNESS_OUTPUT_LIMIT || outcome.failure === AI_HARNESS_NO_OUTPUT) {
        emitTurn("failed");
        await progress.enqueueOperation(async () => undefined);
        const result: PublicKnowledgeRunnerResult = {
          threadId, turnId: input.operationId, status: "failed", errorCode: outcome.failure,
          outputText: limitPublicKnowledgeOutput(outputText),
        };
        await atomicJson(resultFile, result);
        return result;
      }
      enqueueProgress({
        method: "item/completed",
        params: {
          threadId: input.conversationId,
          turnId: input.operationId,
          item: {
            id: itemId,
            type: "agentMessage",
            phase: "final_answer",
            text: limitPublicKnowledgeOutput(outputText),
          },
        },
      });
      emitTurn("completed");
      await progress.enqueueOperation(async () => undefined);
      const result: PublicKnowledgeRunnerResult = {
        threadId,
        turnId: input.operationId,
        status: "completed",
        outputText: limitPublicKnowledgeOutput(outputText),
      };
      await atomicJson(resultFile, result);
      return result;
    } catch (error) {
      this.options.logger.warn(
        {
          operationId: input.operationId,
          errorClass: error instanceof Error ? error.name : "unknown",
        },
        "public knowledge turn failed",
      );
      const cancelled = await readRuntimeFile(cancellationMarker)
        .then(() => true, () => false);
      emitTurn(cancelled ? "interrupted" : "failed");
      await progress.enqueueOperation(async () => undefined);
      const failed: PublicKnowledgeRunnerResult = {
        threadId,
        turnId: input.operationId,
        status: cancelled ? "interrupted" : "failed",
        outputText: limitPublicKnowledgeOutput(outputText),
      };
      await atomicJson(resultFile, failed);
      return failed;
    } finally {
      clearTimeout(timer);
      cancellation.abort();
      lease?.release();
      try {
        child?.output.destroy();
        await child?.closed;
        if (runtimeHome) {
          if (this.options.processIdentity) {
            await makeDirectoryTreeRemovable(runtimeHome, this.options.processIdentity);
          }
          await rm(runtimeHome, { recursive: true, force: true });
        }
      } finally {
        await gateway.close();
      }
    }
  }
}

async function runtimeDirectoryExists(directory: string): Promise<boolean> {
  try {
    const info = await lstat(directory);
    if (!info.isDirectory())
      throw new Error("invalid public knowledge directory");
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

async function assertRuntimeDirectory(directory: string): Promise<void> {
  if (!(await runtimeDirectoryExists(directory))) {
    throw new Error("invalid public knowledge directory");
  }
}

async function ensureRuntimeDirectory(
  directory: string,
  mode: number,
  identity?: ProcessIdentity,
): Promise<void> {
  try {
    await mkdir(directory, { mode });
  } catch (error) {
    if (!isNodeError(error, "EEXIST")) throw error;
  }
  await assertRuntimeDirectory(directory);
  if (identity) {
    const handle = await open(
      directory,
      constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW,
    );
    try {
      await handle.chown(identity.uid, identity.gid);
      await handle.chmod(mode);
    } finally {
      await handle.close();
    }
  }
}

async function readRuntimeFile(file: string): Promise<string> {
  const handle = await open(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await handle.stat()).isFile())
      throw new Error("invalid public knowledge file");
    return await handle.readFile("utf8");
  } finally {
    await handle.close();
  }
}

async function atomicJson(file: string, value: unknown): Promise<void> {
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(value), { flag: "wx", mode: 0o640 });
  await rename(temporary, file);
}
function isMissing(error: unknown): boolean {
  return isNodeError(error, "ENOENT");
}
