import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Logger } from "pino";
import lockfile from "proper-lockfile";
import {
  publicKnowledgeConcurrencyLimit,
  codexMessagePhaseSchema,
  publicKnowledgeOutputLimit,
  limitPublicKnowledgeOutput,
  publicKnowledgeRunnerInputSchema,
  publicKnowledgeRunnerResultSchema,
  type PublicKnowledgeRunnerInput,
  type PublicKnowledgeRunnerResult,
} from "@linksense/shared";
import {
  CodexJsonRpcClient,
  type ChildProcessFactory,
} from "../codex/json-rpc-client.js";
import {
  linkSenseModelProviderConfigOverrides,
  linkSenseModelProviderId,
} from "../codex/runtime-config-overrides.js";
import {
  ModelGateway,
  modelGatewayEnvironmentKey,
  type ModelGatewayLease,
} from "../model-gateway/model-gateway.js";
import type { ProcessIdentity } from "../child-process-isolation.js";
import type { CodexUserInput } from "../codex/protocol.js";
import { isNodeError, safeChildPath } from "../controller/worker-provider-utils.js";
import { OrderedBatchQueue } from "../ordered-batch-queue.js";
import {
  projectPublicKnowledgeProgress,
  type PublicKnowledgeProgress,
} from "./progress.js";

const threadResponse = z.object({
  thread: z.object({
    id: z.string().min(1),
    modelProvider: z.literal(linkSenseModelProviderId),
  }),
});
const skillsResponse = z.object({
  data: z.array(
    z.object({
      skills: z.array(
        z.object({ name: z.string(), path: z.string(), enabled: z.boolean() }),
      ),
    }),
  ),
});
const notification = z.object({
  method: z.string(),
  params: z
    .object({
      threadId: z.string().optional(),
      turnId: z.string().optional(),
      delta: z.string().optional(),
      item: z
        .object({
          type: z.string(),
          phase: codexMessagePhaseSchema.nullable().optional(),
        })
        .passthrough()
        .optional(),
      turn: z
        .object({
          id: z.string(),
          status: z.enum(["completed", "failed", "interrupted", "inProgress"]),
          items: z
            .array(
              z
                .object({
                  type: z.string(),
                  text: z.string().optional(),
                  phase: codexMessagePhaseSchema.nullable().optional(),
                })
                .passthrough(),
            )
            .optional(),
        })
        .optional(),
    })
    .passthrough(),
});
const zeroPricing = {
  input_price_per_million: "0",
  cached_input_price_per_million: "0",
  output_price_per_million: "0",
};
export const publicKnowledgeNativeOverrides = [
  'approval_policy="never"',
  'sandbox_mode="read-only"',
  'web_search="disabled"',
  "features.shell_tool=false",
  "features.shell_snapshot=false",
  "features.unified_exec=false",
  "features.js_repl=false",
  "features.apply_patch_freeform=false",
  "agents.enabled=false",
  "features.memories=false",
  "features.plugins=false",
  "features.remote_plugin=false",
  "features.apps=false",
  "features.hooks=false",
  "features.browser_use=false",
  "features.computer_use=false",
  "features.image_generation=false",
  "features.workspace_dependencies=false",
  "features.tool_suggest=false",
  "skills.include_instructions=false",
  "skills.bundled.enabled=false",
  "memories.generate_memories=false",
  "memories.use_memories=false",
  "mcp_servers={}",
  "project_doc_max_bytes=0",
  "check_for_update_on_startup=false",
] as const;
type LiveTurn = {
  operationId: string;
  client: CodexJsonRpcClient | null;
  threadId: string | null;
  turnId: string | null;
  interruptRequested: boolean;
};

/** One bounded application worker serves many isolated, durable native threads. */
export class PublicKnowledgeRuntime {
  private readonly active = new Map<string, LiveTurn>();
  private readonly supervisorIdentity: ProcessIdentity | undefined;

  constructor(
    private readonly options: {
      root: string;
      command: string;
      logger: Logger;
      processIdentity?: ProcessIdentity;
      childProcessFactory?: ChildProcessFactory;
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
    await ensureRuntimeDirectory(conversation, 0o770);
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
    )
      return null;
    try {
      await readRuntimeFile(safeChildPath(directory, `${operationId}.started`));
    } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
    // A dead supervisor cannot provide a terminal native event. Observe the
    // abandoned operation after its lock expires; never replay its input.
    let threadId: string | null = null;
    try {
      threadId = z
        .string()
        .min(1)
        .max(200)
        .parse(
          JSON.parse(
            await readRuntimeFile(path.join(directory, "thread.json")),
          ),
        );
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
    active.interruptRequested = true;
    if (active.client && active.threadId && active.turnId)
      await active.client.request("turn/interrupt", {
        threadId: active.threadId,
        turnId: active.turnId,
      });
  }
  async close(): Promise<void> {
    await Promise.all(
      [...this.active.values()].map((item) => item.client?.close()),
    );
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
      return await this.runLocked(root, input, publish);
    } finally {
      await release();
    }
  }
  private async runLocked(
    root: string,
    input: z.output<typeof publicKnowledgeRunnerInputSchema>,
    publish?: (events: readonly PublicKnowledgeProgress[]) => Promise<void>,
  ): Promise<PublicKnowledgeRunnerResult> {
    const previous = await this.readResult(root, input.operationId);
    if (previous) return previous;
    if (this.active.has(root)) throw new Error("public conversation is active");
    if (this.active.size >= publicKnowledgeConcurrencyLimit)
      throw new Error("public worker capacity reached");
    const home = path.join(root, "home"),
      codexHome = path.join(home, ".codex"),
      workspace = path.join(home, "workspace");
    for (const directory of [root, home, codexHome, workspace]) {
      await ensureRuntimeDirectory(
        directory,
        0o770,
        this.options.processIdentity,
      );
    }
    // Only the selected instruction files exist in this visitor's native home.
    // Package scripts, references and owner-wide Skill directories are never mounted.
    const agentsRoot = path.join(home, ".agents");
    await ensureRuntimeDirectory(agentsRoot, 0o750, this.supervisorIdentity);
    const skillsRoot = path.join(agentsRoot, "skills");
    await rm(skillsRoot, { recursive: true, force: true });
    if (input.skills.length)
      await ensureRuntimeDirectory(skillsRoot, 0o750, this.supervisorIdentity);
    const skillInputs: Extract<CodexUserInput, { type: "skill" }>[] = [];
    for (const skill of input.skills) {
      const directory = safeChildPath(skillsRoot, skill.id);
      await ensureRuntimeDirectory(directory, 0o750, this.supervisorIdentity);
      const target = path.join(directory, "SKILL.md");
      const handle = await open(target, "wx", 0o640);
      try {
        await handle.writeFile(skill.markdown);
        if (this.supervisorIdentity)
          await handle.chown(
            this.supervisorIdentity.uid,
            this.supervisorIdentity.gid,
          );
      } finally {
        await handle.close();
      }
      skillInputs.push({
        type: "skill",
        name: skill.name,
        path: await realpath(target),
      });
    }
    // The start marker survives a lost HTTP response. It authorizes observation,
    // never another turn/start for the same operation.
    const marker = safeChildPath(root, `${input.operationId}.started`);
    const cancellation = safeChildPath(root, `${input.operationId}.cancelled`);
    const resultFile = safeChildPath(root, `${input.operationId}.result.json`);
    const threadFile = path.join(root, "thread.json");
    await writeFile(marker, "started", { flag: "wx", mode: 0o640 });
    const gateway = new ModelGateway({ logger: this.options.logger });
    let lease: ModelGatewayLease | undefined;
    let client: CodexJsonRpcClient | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let settled = false;
    let outputText = "";
    let partialAnswerSeen = false;
    let turnRequested = false;
    const displayedCharacters = new Map<string, number>();
    const progress = new OrderedBatchQueue<PublicKnowledgeProgress>(
      async (events) => {
        if (publish) await publish(events);
      },
      { maxCount: 32, maxBytes: 256 * 1024 },
    );
    const live: LiveTurn = {
      operationId: input.operationId,
      client: null,
      threadId: null,
      turnId: null,
      interruptRequested: false,
    };
    try {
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
        ...(input.provider.supportsImageInput === undefined
          ? {}
          : { supportsImageInput: input.provider.supportsImageInput }),
      });
      client = new CodexJsonRpcClient({
        command: this.options.command,
        userHome: home,
        codexHome,
        logger: this.options.logger,
        ...(this.options.childProcessFactory
          ? { childProcessFactory: this.options.childProcessFactory }
          : {}),
        ...(this.options.processIdentity
          ? { processIdentity: this.options.processIdentity }
          : {}),
        runtimeEnvironment: {
          [modelGatewayEnvironmentKey]: lease.token,
          TOKIO_WORKER_THREADS: "2",
        },
        configOverrides: [
          ...publicKnowledgeNativeOverrides,
          `skills.include_instructions=${input.skills.length > 0}`,
          ...linkSenseModelProviderConfigOverrides({
            baseUrl: gateway.baseUrl,
            protocolMode: input.provider.protocolMode,
            allowWebSockets: false,
            ...(input.provider.modelContextWindow
              ? { modelContextWindow: input.provider.modelContextWindow }
              : {}),
            ...(input.provider.modelAutoCompactTokenLimit
              ? {
                  modelAutoCompactTokenLimit:
                    input.provider.modelAutoCompactTokenLimit,
                }
              : {}),
          }),
          `model_provider=${JSON.stringify(linkSenseModelProviderId)}`,
          `model=${JSON.stringify(input.model)}`,
        ],
        onServerRequest: async () => {
          throw new Error(
            "public knowledge runtime does not authorize tool or approval requests",
          );
        },
      });
      live.client = client;
      this.active.set(root, live);
      const terminal = new Promise<PublicKnowledgeRunnerResult>(
        (resolve, reject) => {
          client?.on("notification", (raw: unknown) => {
            const parsed = notification.safeParse(raw);
            if (!parsed.success || settled) return;
            const { method, params } = parsed.data;
            if (params.threadId !== live.threadId) return;
            if (!turnRequested) return;
            const nativeTurnId = params.turn?.id ?? params.turnId;
            if (live.turnId && nativeTurnId && nativeTurnId !== live.turnId)
              return;
            if (publish)
              for (const event of projectPublicKnowledgeProgress(raw, {
                conversationId: input.conversationId,
                operationId: input.operationId,
                workspace,
                codexHome,
              })) {
                const delta = event.params.notification;
                if (
                  (delta.method === "item/started" ||
                    delta.method === "item/completed") &&
                  delta.params.item.type === "agentMessage"
                )
                  displayedCharacters.set(
                    delta.params.item.id,
                    Math.max(
                      displayedCharacters.get(delta.params.item.id) ?? 0,
                      delta.params.item.text.length,
                    ),
                  );
                if (delta.method === "item/agentMessage/delta") {
                  const used =
                    displayedCharacters.get(delta.params.itemId) ?? 0;
                  delta.params.delta = limitPublicKnowledgeOutput(
                    delta.params.delta,
                    Math.max(0, publicKnowledgeOutputLimit - used),
                  );
                  if (!delta.params.delta) continue;
                  displayedCharacters.set(
                    delta.params.itemId,
                    used + delta.params.delta.length,
                  );
                }
                const key =
                  delta.method === "item/agentMessage/delta" ||
                  delta.method === "item/reasoning/summaryTextDelta"
                    ? `${delta.method}:${delta.params.itemId}`
                    : null;
                void progress
                  .enqueue(event, key, Buffer.byteLength(JSON.stringify(event)))
                  .catch(() =>
                    this.options.logger.error(
                      { operationId: input.operationId },
                      "public progress delivery could not be persisted",
                    ),
                  );
              }
            if (method === "turn/started" && params.turn)
              live.turnId = params.turn.id;
            if (
              params.item?.type === "agentMessage" &&
              params.item.phase === "partial_answer"
            ) {
              partialAnswerSeen = true;
            }
            if (method === "item/agentMessage/delta" && params.delta)
              outputText = limitPublicKnowledgeOutput(
                outputText + params.delta,
              );
            if (
              method === "turn/completed" &&
              params.turn &&
              params.turn.status !== "inProgress" &&
              live.threadId
            ) {
              settled = true;
              const messages = params.turn.items?.filter(
                (item) => item.type === "agentMessage",
              );
              const answer =
                messages
                  ?.filter((item) => item.phase === "final_answer")
                  .at(-1) ??
                messages?.filter((item) => item.phase !== "partial_answer").at(-1);
              // Codex omits partial answers from terminal history. Previously
              // streamed partial text must not become the final result fallback.
              const fallbackOutput =
                partialAnswerSeen ||
                messages?.some((item) => item.phase === "partial_answer")
                  ? ""
                  : outputText;
              resolve({
                threadId: live.threadId,
                turnId: params.turn.id,
                status: params.turn.status,
                outputText: limitPublicKnowledgeOutput(
                  answer?.text ?? fallbackOutput,
                ),
              });
            }
          });
          const onExit = () => {
            if (!settled) {
              settled = true;
              reject(new Error("public native process exited"));
            }
          };
          client?.once("exit", onExit);
          timer = setTimeout(() => {
            if (!settled)
              reject(new Error("public knowledge turn deadline exceeded"));
          }, this.options.timeoutMs ?? 180_000);
          timer.unref();
        },
      );
      // Handle early failures before awaiting the terminal promise.
      void terminal.catch(() => undefined);
      await client.initialize();
      if (skillInputs.length) {
        const available = skillsResponse.parse(
          await client.request("skills/list", {
            cwds: [workspace],
            forceReload: true,
          }),
        );
        for (const skill of skillInputs) {
          if (
            !available.data.some((entry) =>
              entry.skills.some(
                (item) =>
                  item.enabled &&
                  item.name === skill.name &&
                  item.path === skill.path,
              ),
            )
          )
            throw new Error("selected public Skill is unavailable");
        }
      }
      let storedThreadId: string | null = null;
      try {
        storedThreadId = z
          .string()
          .min(1)
          .max(200)
          .parse(
            JSON.parse(await readRuntimeFile(threadFile)),
          );
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
      if (input.threadId && storedThreadId !== input.threadId)
        throw new Error("public thread binding mismatch");
      const params = {
        model: input.model,
        modelProvider: linkSenseModelProviderId,
        cwd: workspace,
        approvalPolicy: "never",
        sandbox: "read-only",
        baseInstructions: input.instructions,
        developerInstructions: null,
        config: { "tools.update_plan.enabled": false },
      };
      const response = threadResponse.parse(
        await client.request(
          storedThreadId ? "thread/resume" : "thread/start",
          {
            ...params,
            ...(storedThreadId
              ? { threadId: storedThreadId, excludeTurns: true }
              : {}),
          },
        ),
      );
      live.threadId = response.thread.id;
      if (storedThreadId && live.threadId !== storedThreadId)
        throw new Error("public native thread changed");
      await atomicJson(threadFile, live.threadId);
      try {
        await readRuntimeFile(cancellation);
        const result: PublicKnowledgeRunnerResult = {
          threadId: live.threadId,
          turnId: null,
          status: "interrupted",
          outputText: "",
        };
        await atomicJson(resultFile, result);
        return result;
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
      turnRequested = true;
      const started = z.object({ turn: z.object({ id: z.string() }) }).parse(
        await client.request("turn/start", {
          threadId: live.threadId,
          input: [
            { type: "text", text: input.inputText, text_elements: [] },
            ...skillInputs,
          ],
          model: input.model,
          effort: input.reasoningEffort,
        }),
      );
      live.turnId = started.turn.id;
      lease.setTurnCorrelation({
        turnId: input.operationId,
        codexTurnId: live.turnId,
        modelTransitionNonce: null,
      });
      if (live.interruptRequested)
        await this.interrupt(
          input.applicationId,
          input.conversationId,
          input.operationId,
        );
      const result = await terminal;
      await progress.enqueueOperation(async () => undefined);
      await atomicJson(resultFile, result);
      return result;
    } catch {
      await progress.enqueueOperation(async () => undefined);
      if (live.turnId && client?.isHealthy)
        await client
          .request("turn/interrupt", {
            threadId: live.threadId,
            turnId: live.turnId,
          })
          .catch(() => undefined);
      const failed: PublicKnowledgeRunnerResult = {
        threadId: live.threadId ?? input.threadId,
        turnId: live.turnId,
        status: "failed",
        outputText,
      };
      await atomicJson(resultFile, failed);
      return failed;
    } finally {
      clearTimeout(timer);
      await client?.close();
      lease?.release();
      await gateway.close();
      this.active.delete(root);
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
