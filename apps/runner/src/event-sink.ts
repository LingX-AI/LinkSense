import type { WebSearchRequest } from "@linksense/shared";
import { z } from "zod";
import { WebSearchRequestError, webSearchErrorFromApi } from "./web-search-error.js";
import type { Logger } from "pino";
import { relative } from "node:path";

import {
  browserUseFailure,
  RUNNER_EVENT_BATCH_MAX_COUNT,
  RUNNER_EVENT_BATCH_TARGET_BYTES,
  runnerEventBatchReceiptSchema,
  runnerStartSettledSchema,
  runnerStartSettledReceiptSchema,
  sensitiveDataRelayResultSchema,
  userWorkspacePathSchema,
  imageGenerationTimeouts,
  harnessFormResultSchema,
  harnessImageResultSchema,
  type HarnessImageRequest,
  type HarnessImageResult,
  type HarnessFormExchange,
  type HarnessFormResult,
  imagePreviewRegistrationSchema,
  imagePreviewRegistrationResultSchema,
  knowledgeDocumentDownloadTicketSchema,
  runnerPrivacyMaskingCaptureSchema,
  WEB_SITE_BACKEND_PREPARE_TIMEOUT_MS,
  type BrowserUseRequest,
  type ImagePreviewRegistration,
  type InternalWebSiteToolConfirm,
  type InternalWebSiteToolRequest,
  type KnowledgeDocumentDownloadInput,
  type KnowledgeDocumentDownloadTicket,
  type RunnerStartSettled,
  type RunnerHarnessStatusInput,
  type SensitiveDataRelayInput,
  type SensitiveDataRelayResult,
} from "@linksense/shared";
import type {
  ImageGenerationRequest,
  RunnerMemoryUsageCapture,
  RunnerHeartbeat,
  RunnerPrivacyMaskingCapture,
} from "@linksense/shared";
import type {
  LinkSensePublishedEvent,
  LinkSenseRunnerEvent,
} from "./codex/event-mapper.js";
import { fileServiceErrorFromApi } from "./file-service-error.js";
import { ImagePreviewRequestError } from "./image-preview-error.js";
import { imageGenerationErrorFromApi, imageGenerationErrorFromTransport } from "./image-generation-error.js";
import { fetchImageGeneration, imageGenerationInternalPath, readImageGenerationResponse } from "./image-generation-http.js";
import { knowledgeSearchErrorFromApi } from "./knowledge-search-error.js";
import { knowledgeServiceErrorFromApi } from "./knowledge-service-error.js";
import { knowledgeDownloadInternalPath, knowledgeDownloadIssueInternalPath } from "./knowledge-download-relay.js";
import { skillCreatorErrorFromApi } from "./skill-creator-error.js";
import { skillManagementErrorFromApi } from "./skill-management-error.js";
import type { InternalSkillManagementRequest } from "@linksense/shared";
import { applicationBuilderErrorFromApi } from "./application-builder-error.js";
import { webSiteErrorFromApi } from "./web-site-error.js";
import { currentUserInfoErrorFromApi } from "./current-user-error.js";
import { automationErrorFromApi } from "./automation-error.js";
import { webSiteToolErrorFromApi } from "./web-site-tool-error.js";
import type { AutomationToolRequest } from "@linksense/shared";
import { connectionErrorFromApi } from "./connection-error.js";
import type { ConnectionInput } from "@linksense/shared";
import {
  organizationMemoryApiErrorSchema,
  OrganizationMemoryToolError,
  type OrganizationMemoryApiAction,
} from "./organization-memory-tool.js";
import {
  DEFAULT_KNOWLEDGE_SEARCH_TIMEOUT_MS,
  deriveKnowledgeSearchTimeouts,
} from "./knowledge-search-timeout.js";
import { RunnerEventOutboxStore, type RunnerEventOutboxDeliveryInput, type RunnerEventOutboxEntry } from "./workspace/event-outbox.js";
import { MemoryUsageOutboxStore } from "./workspace/memory-usage-outbox.js";
import { WorkspaceManager } from "./workspace/workspace-manager.js";

export interface RunnerEventSink {
  searchWeb?(input: { conversationId: string; turnId: string; request: WebSearchRequest; signal?: AbortSignal }): Promise<unknown>;
  manageSkills?(input: InternalSkillManagementRequest & { signal?: AbortSignal }): Promise<unknown>;
  manageAutomation?(input: {
    conversationId: string;
    turnId: string;
    request: AutomationToolRequest;
    signal?: AbortSignal;
  }): Promise<unknown>;
  manageWebSite?(input: (InternalWebSiteToolRequest | InternalWebSiteToolConfirm) & { signal: AbortSignal }): Promise<unknown>;
  accessOrganizationMemory?(input: OrganizationMemoryApiAction & {
    conversationId: string;
    turnId: string;
    signal: AbortSignal;
  }): Promise<unknown>;
  accessConnection?(input: {
    conversationId: string;
    turnId: string;
    input: ConnectionInput;
    signal?: AbortSignal;
  }): Promise<unknown>;
  reportStartSettled?(input: RunnerStartSettled): Promise<void>;
  /** Atomically persists the event before returning. */
  publish(conversationId: string, event: LinkSensePublishedEvent): Promise<void>;
  /** Persists every original event, in order, before returning. */
  publishBatch(conversationId: string, events: readonly LinkSensePublishedEvent[]): Promise<void>;
  reportProcessExit(input: ProcessExitReport): Promise<void>;
  registerArtifact(input: {
    conversationId: string;
    turnId: string;
    workspaceRelativePath: string;
    displayName: string;
    mimeType?: string;
    artifactKind?: string;
    webRootRelativePath?: string;
  }, signal?: AbortSignal): Promise<unknown>;
  viewHarnessImage?(input: HarnessImageRequest): Promise<HarnessImageResult>;
  exchangeHarnessForm?(input: HarnessFormExchange, signal?: AbortSignal): Promise<HarnessFormResult>;
  registerImagePreview(input: ImagePreviewRegistration): Promise<unknown>;
  generateImage?(input: {
    conversationId: string;
    turnId: string;
    request: ImageGenerationRequest;
    signal?: AbortSignal;
  }): Promise<unknown>;
  previewSkillZip?(input: {
    conversationId: string;
    turnId: string;
    workspaceRelativePath: string;
  }): Promise<unknown>;
  applicationBuilder?(input: { conversationId: string; turnId: string; request: import("@linksense/shared").ApplicationBuilderRequest }): Promise<unknown>;
  webSite?(input: { conversationId: string; turnId: string; request: import("@linksense/shared").WebSiteLegacyToolRequest }): Promise<unknown>;
  confirmSkillInstall?(input: {
    conversationId: string;
    turnId: string;
    installToken: string;
  }): Promise<unknown>;
  searchKnowledge?(input: {
    conversationId: string;
    turnId: string;
    query: string;
    finalTopK: number;
    candidateMultiplier: number;
    numCandidates?: number;
    minScore: number;
    signal?: AbortSignal;
  }): Promise<unknown>;
  listKnowledgeDocuments?(input: {
    conversationId: string;
    turnId: string;
    cursor?: string;
    signal?: AbortSignal;
  }): Promise<unknown>;
  getKnowledgeDocumentMarkdown?(input: {
    conversationId: string;
    turnId: string;
    documentRef: string;
    cursor?: string;
    signal?: AbortSignal;
  }): Promise<unknown>;
  issueKnowledgeDocumentDownload?(input: {
    conversationId: string;
    turnId: string;
    document: KnowledgeDocumentDownloadInput;
    signal: AbortSignal;
  }): Promise<KnowledgeDocumentDownloadTicket>;
  downloadKnowledgeDocument?(input: {
    conversationId: string;
    turnId: string;
    downloadToken: string;
    signal: AbortSignal;
  }): Promise<Response>;
  getCurrentUserInfo?(input: {
    conversationId: string;
    turnId: string;
  }): Promise<unknown>;
  readConversationReference?(input: {
    conversationId: string;
    turnId: string;
    input: import("@linksense/shared").ReadConversationReferenceInput;
    signal?: AbortSignal;
  }): Promise<unknown>;
  browserUse?(input: { conversationId: string; turnId: string; input: BrowserUseRequest; signal?: AbortSignal }): Promise<unknown>;
  requestMonitoringStop?(input: { conversationId: string; turnId: string }): Promise<unknown>;
  emitInteractiveApplicationEvent?(input: {
    conversationId: string;
    projectionTurnId: string;
    runtimeGeneration: string;
    name: string;
    payload: unknown;
  }): Promise<unknown>;
  resumeConversation?(conversationId: string): Promise<void>;
  flushConversation?(conversationId: string, timeoutMs?: number): Promise<void>;
  stopConversationDelivery?(conversationId: string): Promise<void>;
  alignConversationThread?(
    conversationId: string,
    codexThreadId: string,
  ): Promise<void>;
  recordMemoryUsage?(capture: RunnerMemoryUsageCapture): Promise<void>;
  recordPrivacyMasking?(capture: RunnerPrivacyMaskingCapture): Promise<void>;
}

export type ProcessExitReport = {
  conversationId: string;
  projectionTurnId: string;
  capabilityGeneration: string;
};

type HttpRunnerEventSinkOptions = {
  serviceSessionId?: string;
  serviceSessionIdForConversation?: (conversationId: string) => string | undefined;
  deferHarnessTerminal?: (conversationId: string, turnId: string) => boolean;
  logger?: Pick<Logger, "warn" | "error">;
  fetch?: typeof fetch;
  requestTimeoutMs?: number;
  processExitTimeoutMs?: number;
  knowledgeSearchTimeoutMs?: number;
  retryBaseMs?: number;
  retryMaxMs?: number;
  shutdownGraceMs?: number;
};

const organizationMemoryPaths = {
  full: "/internal/organization-memory/full",
  entry: "/internal/organization-memory/entry",
  "prepare-proposal": "/internal/organization-memory/prepare-proposal",
  proposals: "/internal/organization-memory/proposals",
} satisfies Record<OrganizationMemoryApiAction["operation"], string>;

/**
 * HTTP-backed event sink with a per-conversation durable outbox.
 *
 * `publish` never waits for the API. It first commits a sanitized event to the
 * supervisor-only task control directory and then wakes a background, ordered
 * delivery worker.
 */
export class HttpRunnerEventSink implements RunnerEventSink {
  private readonly outbox: RunnerEventOutboxStore;
  private readonly memoryUsageOutbox: MemoryUsageOutboxStore;
  private readonly workers = new Map<string, { done: Promise<void>; stop: AbortController; recheck: boolean }>();
  private readonly deliveryWakeVersions = new Map<string, number>();
  private readonly deliveryWaiters = new Map<string, AbortController>();
  private readonly memoryUsageWorkers = new Map<string, Promise<void>>();
  private readonly conversationThreads = new Map<string, string>();
  private readonly stopController = new AbortController();
  private accepting = true;

  constructor(
    private readonly apiUrl: string,
    private readonly sharedSecret: string,
    private readonly workspaceManager: WorkspaceManager,
    private readonly options: HttpRunnerEventSinkOptions = {},
  ) {
    this.outbox = new RunnerEventOutboxStore(workspaceManager);
    this.memoryUsageOutbox = new MemoryUsageOutboxStore(workspaceManager);
  }

  async publish(
    conversationId: string,
    event: LinkSensePublishedEvent,
  ): Promise<void> {
    await this.publishBatch(conversationId, [event]);
  }

  readHarnessDeliveryState(
    conversationId: string,
    input: RunnerHarnessStatusInput,
  ): ReturnType<RunnerEventOutboxStore["readHarnessDeliveryState"]> {
    return this.outbox.readHarnessDeliveryState(conversationId, input);
  }

  async authorizeSensitiveData(
    ownerId: string,
    input: SensitiveDataRelayInput,
    signal: AbortSignal,
  ): Promise<SensitiveDataRelayResult> {
    const response = await this.request("/internal/runner/sensitive-data", input, ownerId, signal);
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Sensitive data routing is unavailable");
    }
    return z.object({ data: sensitiveDataRelayResultSchema }).parse(await response.json()).data;
  }

  async publishBatch(
    conversationId: string,
    events: readonly LinkSensePublishedEvent[],
  ): Promise<void> {
    if (!this.accepting) {
      throw new Error("runner event sink is closing");
    }
    const activeThreadId = this.conversationThreads.get(conversationId);
    const currentEvents = events.filter(event => {
      const eventThreadId = runnerEventThreadId(event);
      return !activeThreadId || !eventThreadId || eventThreadId === activeThreadId;
    });
    if (currentEvents.length === 0) return;
    await this.outbox.appendBatch(conversationId, currentEvents);
    this.startWorker(conversationId);
  }

  async publishBatchWithDeliveryIds(
    conversationId: string,
    deliveries: readonly RunnerEventOutboxDeliveryInput[],
    persistWatermark?: () => Promise<void>,
  ): Promise<void> {
    if (!this.accepting) {
      throw new Error("runner event sink is closing");
    }
    const activeThreadId = this.conversationThreads.get(conversationId);
    const current = deliveries.filter(({ event }) => {
      const eventThreadId = runnerEventThreadId(event);
      return !activeThreadId || !eventThreadId || eventThreadId === activeThreadId;
    });
    if (current.length === 0) return;
    await this.outbox.appendBatchWithDeliveryIds(conversationId, current, persistWatermark);
    this.startWorker(conversationId);
  }

  async adoptDurableTurn(
    conversationId: string,
    input: Pick<RunnerHarnessStatusInput, "harness" | "expectedRuntimeGeneration" | "projectionTurnId">,
    epoch: number,
  ): Promise<void> {
    await this.outbox.adoptDurableTurn(conversationId, input, epoch);
    this.deliveryWakeVersions.set(conversationId, (this.deliveryWakeVersions.get(conversationId) ?? 0) + 1);
    this.deliveryWaiters.get(conversationId)?.abort();
    await this.resumeConversation(conversationId);
  }

  readDurableProjection(
    conversationId: string,
    key: string,
  ): Promise<unknown | null> {
    return this.outbox.readDurableProjection(conversationId, key);
  }

  writeDurableProjection(
    conversationId: string,
    key: string,
    value: unknown,
  ): Promise<void> {
    return this.outbox.writeDurableProjection(conversationId, key, value);
  }

  listPendingEvents(conversationId: string): Promise<RunnerEventOutboxEntry[]> {
    return this.outbox.list(conversationId);
  }

  async alignConversationThread(
    conversationId: string,
    codexThreadId: string,
  ): Promise<void> {
    this.conversationThreads.set(conversationId, codexThreadId);
    const removed = await this.outbox.removeForeignThreadEntries(
      conversationId,
      codexThreadId,
    );
    if (removed > 0) {
      this.options.logger?.warn(
        { conversationId, removedEventCount: removed },
        "discarded runner events from non-conversation Codex threads",
      );
    }
    this.startWorker(conversationId);
  }

  async restore(readyConversations?: readonly string[]): Promise<void> {
    const [conversationIds, ownerIds] = await Promise.all([
      readyConversations ?? this.workspaceManager.listConversationIds(),
      this.workspaceManager.listOwnerIds(),
    ]);
    await Promise.all([
      ...conversationIds.map((conversationId) =>
        this.resumeConversation(conversationId),
      ),
      ...ownerIds.map(async (ownerId) => {
        const entry = await this.memoryUsageOutbox.peek(ownerId);
        if (entry) this.startMemoryUsageWorker(ownerId);
      }),
    ]);
  }

  async recordMemoryUsage(
    capture: RunnerMemoryUsageCapture,
  ): Promise<void> {
    if (!this.accepting) {
      throw new Error("runner event sink is closing");
    }
    const entry = await this.memoryUsageOutbox.append(capture);
    this.startMemoryUsageWorker(entry.ownerId);
  }

  async recordPrivacyMasking(
    capture: RunnerPrivacyMaskingCapture,
  ): Promise<void> {
    if (!this.accepting) return;
    const { hints, ...counts } = runnerPrivacyMaskingCaptureSchema.parse(capture);
    const pathname = "/internal/runner/privacy-masking";
    if (hints.length === 0) {
      await this.post(pathname, counts, counts.owner_id);
      return;
    }
    const response = await this.request(pathname, { ...counts, hints }, counts.owner_id);
    const result = await parseResponseBody(response);
    if (response.ok) return;
    if (response.status === 400 && asRecord(result).error_code === "VALIDATION_ERROR") {
      await this.post(pathname, counts, counts.owner_id);
      return;
    }
    throw new Error(`LinkSense internal API request failed (${response.status})`);
  }

  async resumeConversation(conversationId: string): Promise<void> {
    const entry = await this.outbox.peek(conversationId);
    if (entry && !this.isDeferredTerminal(entry)) this.startWorker(conversationId);
  }

  private isDeferredTerminal({ conversationId, event }: RunnerEventOutboxEntry): boolean {
    return "harness" in event && event.eventType === "conversation.status.changed" &&
      this.options.deferHarnessTerminal?.(conversationId, event.turnId) === true;
  }

  async reportStartSettled(input: RunnerStartSettled): Promise<void> {
    const body = runnerStartSettledSchema.parse(input);
    // This control request must bypass events waiting for that very projection.
    const response = await this.post("/internal/runner/start-settled", body,
      this.workspaceManager.ownerFor(body.conversationId));
    const receipt = runnerStartSettledReceiptSchema.parse(asRecord(response).data);
    if (!receipt.settled) throw new Error("start operation projection is pending");
    if (this.workers.has(body.conversationId)) {
      this.deliveryWakeVersions.set(body.conversationId,
        (this.deliveryWakeVersions.get(body.conversationId) ?? 0) + 1);
      this.deliveryWaiters.get(body.conversationId)?.abort();
    }
    await this.resumeConversation(body.conversationId);
  }

  async flushConversation(
    conversationId: string,
    timeoutMs = 250,
  ): Promise<void> {
    await this.resumeConversation(conversationId);
    const worker = this.workers.get(conversationId);
    if (!worker) return;
    await Promise.race([worker.done, delay(timeoutMs)]);
  }

  /** Join in-flight receipts before the caller removes this conversation's outbox. */
  async stopConversationDelivery(conversationId: string): Promise<void> {
    const worker = this.workers.get(conversationId);
    if (!worker) return;
    worker.stop.abort();
    await worker.done;
  }

  async close(graceMs = this.options.shutdownGraceMs ?? 500): Promise<void> {
    this.accepting = false;
    await Promise.race([
      Promise.allSettled([
        ...Array.from(this.workers.values(), worker => worker.done),
        ...this.memoryUsageWorkers.values(),
      ]).then(() => undefined),
      delay(graceMs),
    ]);
    this.stopController.abort();
    await Promise.allSettled([
      ...Array.from(this.workers.values(), worker => worker.done),
      ...this.memoryUsageWorkers.values(),
    ]);
  }

  async reportHeartbeat(ownerId: string, input: RunnerHeartbeat): Promise<void> {
    const response = await this.post("/internal/runner/heartbeat", input, ownerId);
    if (asRecord(asRecord(response).data).confirmed !== true) {
      throw new Error("LinkSense worker heartbeat was not confirmed");
    }
  }

  async reportProcessExit(input: ProcessExitReport): Promise<void> {
    await this.drainConversationOutbox(
      input.conversationId,
      this.options.processExitTimeoutMs ?? 150_000,
    );
    const response = await this.post(
      "/internal/runner/process-exit",
      input,
      this.workspaceManager.ownerFor(input.conversationId),
    );
    const data = asRecord(asRecord(response).data);
    if (
      data.confirmed !== true ||
      (data.outcome !== "succeeded" && data.outcome !== "not_applicable")
    ) {
      throw new Error("LinkSense process-exit recovery was not confirmed");
    }
  }

  private async drainConversationOutbox(
    conversationId: string,
    timeoutMs: number,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    await this.resumeConversation(conversationId);
    while (await this.outbox.peek(conversationId)) {
      if (this.stopController.signal.aborted) {
        throw new Error("runner event sink is closing");
      }
      if (Date.now() >= deadline) {
        throw new Error(
          "runner event outbox was not drained before process-exit recovery",
        );
      }
      const worker = this.workers.get(conversationId);
      if (!worker) {
        this.startWorker(conversationId);
        continue;
      }
      await Promise.race([
        worker.done,
        abortableDelay(
          Math.min(250, Math.max(1, deadline - Date.now())),
          this.stopController.signal,
        ),
      ]);
    }
  }

  registerArtifact(input: {
    conversationId: string;
    turnId: string;
    workspaceRelativePath: string;
    displayName: string;
    mimeType?: string;
    artifactKind?: string;
    webRootRelativePath?: string;
  }): Promise<unknown> {
    return this.postArtifact(
      input,
      this.workspaceManager.ownerFor(input.conversationId),
    );
  }

  async viewHarnessImage(input: HarnessImageRequest): Promise<HarnessImageResult> {
    const response = await this.request(
      "/internal/file-service/view-image", input, this.workspaceManager.ownerFor(input.conversationId),
    );
    if (!response.ok) {
      await response.body?.cancel();
      throw new ImagePreviewRequestError(response.status);
    }
    return harnessImageResultSchema.parse(await response.json());
  }

  async exchangeHarnessForm(input: HarnessFormExchange, signal?: AbortSignal): Promise<HarnessFormResult> {
    const response = await this.request(
      "/internal/runner/interactive-form", input, this.workspaceManager.ownerFor(input.conversationId), signal,
    );
    const body = await parseResponseBody(response);
    if (!response.ok) throw new Error("Harness form exchange rejected");
    return harnessFormResultSchema.parse(body);
  }

  async registerImagePreview(input: ImagePreviewRegistration): Promise<unknown> {
    const response = await this.request(
      "/internal/image-previews",
      imagePreviewRegistrationSchema.parse(input),
      this.workspaceManager.ownerFor(input.conversationId),
    );
    if (!response.ok) throw new ImagePreviewRequestError(response.status);
    return imagePreviewRegistrationResultSchema.parse(await parseResponseBody(response));
  }

  generateImage(input: {
    conversationId: string;
    turnId: string;
    request: ImageGenerationRequest;
    signal?: AbortSignal;
  }): Promise<unknown> {
    const { signal, ...body } = input;
    return this.postImageGeneration(
      body,
      this.workspaceManager.ownerFor(input.conversationId),
      signal,
    );
  }

  previewSkillZip(input: {
    conversationId: string;
    turnId: string;
    workspaceRelativePath: string;
  }): Promise<unknown> {
    return this.postSkillCreator(
      "/internal/skill-creator/preview",
      input,
      this.workspaceManager.ownerFor(input.conversationId),
    );
  }

  async applicationBuilder(input: { conversationId: string; turnId: string; request: import("@linksense/shared").ApplicationBuilderRequest }): Promise<unknown> {
    const paths = this.workspaceManager.pathsFor(input.conversationId);
    const workspacePath = userWorkspacePathSchema.parse(relative(paths.home, paths.workspace));
    const response = await this.request("/internal/application-builder", { ...input, workspacePath }, this.workspaceManager.ownerFor(input.conversationId));
    const body = await parseResponseBody(response);
    if (!response.ok) throw applicationBuilderErrorFromApi(response.status, body);
    return body;
  }
  async webSite(input: { conversationId: string; turnId: string; request: import("@linksense/shared").WebSiteLegacyToolRequest }): Promise<unknown> {
    const response = await this.request("/internal/web-sites", input, this.workspaceManager.ownerFor(input.conversationId));
    const body = await parseResponseBody(response);
    if (!response.ok) throw webSiteErrorFromApi(response.status, body);
    return body;
  }
  async readConversationReference(input: {
    conversationId: string;
    turnId: string;
    input: import("@linksense/shared").ReadConversationReferenceInput;
    signal?: AbortSignal;
  }): Promise<unknown> {
    const { signal, ...body } = input;
    const response = await this.request(
      "/internal/conversation-references/read", body, this.workspaceManager.ownerFor(input.conversationId), signal,
    );
    if (!response.ok) throw new ConversationReferenceRequestError(response.status);
    return parseResponseBody(response);
  }

  async requestMonitoringStop(input: { conversationId: string; turnId: string }): Promise<unknown> {
    const response = await this.request("/internal/automations/request-stop", input, this.workspaceManager.ownerFor(input.conversationId));
    if (!response.ok) throw new ConversationReferenceRequestError(response.status);
    return response.json();
  }

  confirmSkillInstall(input: {
    conversationId: string;
    turnId: string;
    installToken: string;
  }): Promise<unknown> {
    return this.postSkillCreator(
      "/internal/skill-creator/confirm",
      input,
      this.workspaceManager.ownerFor(input.conversationId),
    );
  }

  async manageSkills(input: InternalSkillManagementRequest & { signal?: AbortSignal }): Promise<unknown> {
    const { signal, ...body } = input;
    const response = await this.request("/internal/skills/execute", body, this.workspaceManager.ownerFor(input.conversationId), signal);
    const result = await parseResponseBody(response);
    if (!response.ok) throw skillManagementErrorFromApi(response.status, result);
    return result;
  }

  searchKnowledge(input: {
    conversationId: string;
    turnId: string;
    query: string;
    finalTopK: number;
    candidateMultiplier: number;
    numCandidates?: number;
    minScore: number;
    signal?: AbortSignal;
  }): Promise<unknown> {
    const { signal, ...body } = input;
    return this.postKnowledgeSearch(
      body,
      this.workspaceManager.ownerFor(input.conversationId),
      signal,
    );
  }

  listKnowledgeDocuments(input: {
    conversationId: string;
    turnId: string;
    cursor?: string;
    signal?: AbortSignal;
  }): Promise<unknown> {
    const { signal, ...body } = input;
    return this.postKnowledgeService(
      "/internal/knowledge/documents",
      "list",
      body,
      this.workspaceManager.ownerFor(input.conversationId),
      signal,
    );
  }

  getKnowledgeDocumentMarkdown(input: {
    conversationId: string;
    turnId: string;
    documentRef: string;
    cursor?: string;
    signal?: AbortSignal;
  }): Promise<unknown> {
    const { signal, ...body } = input;
    return this.postKnowledgeService(
      "/internal/knowledge/document-markdown",
      "markdown",
      body,
      this.workspaceManager.ownerFor(input.conversationId),
      signal,
    );
  }

  async issueKnowledgeDocumentDownload(input: {
    conversationId: string;
    turnId: string;
    document: KnowledgeDocumentDownloadInput;
    signal: AbortSignal;
  }): Promise<KnowledgeDocumentDownloadTicket> {
    const { signal, ...body } = input;
    const reply = await this.postKnowledgeService(
      knowledgeDownloadIssueInternalPath,
      "download",
      body,
      this.workspaceManager.ownerFor(input.conversationId),
      signal,
    );
    return knowledgeDocumentDownloadTicketSchema.parse(reply);
  }

  async downloadKnowledgeDocument(input: {
    conversationId: string;
    turnId: string;
    downloadToken: string;
    signal: AbortSignal;
  }): Promise<Response> {
    const { signal, ...body } = input;
    const response = await this.request(
      knowledgeDownloadInternalPath,
      body,
      this.workspaceManager.ownerFor(input.conversationId),
      signal,
    );
    if (!response.ok) {
      throw knowledgeServiceErrorFromApi("download", response.status, await parseResponseBody(response));
    }
    return response;
  }

  async manageAutomation(input: { conversationId: string; turnId: string; request: AutomationToolRequest; signal?: AbortSignal }): Promise<unknown> {
    const { signal, ...body } = input;
    const response = await this.request("/internal/automations/execute", body, this.workspaceManager.ownerFor(input.conversationId), signal);
    const result = await parseResponseBody(response);
    if (!response.ok) throw automationErrorFromApi(response.status, result);
    return result;
  }

  async manageWebSite(input: (InternalWebSiteToolRequest | InternalWebSiteToolConfirm) & { signal: AbortSignal }): Promise<unknown> {
    const { signal, ...body } = input;
    const path = "confirmation" in body ? "/internal/web-sites/confirm" : "/internal/web-sites/execute";
    const timeout = "request" in body && body.request.tool === "prepare_web_site_backend"
      ? WEB_SITE_BACKEND_PREPARE_TIMEOUT_MS + 5_000 : undefined;
    const response = await this.request(path, body, this.workspaceManager.ownerFor(input.conversationId), signal, timeout);
    const result = await parseResponseBody(response);
    if (!response.ok) throw webSiteToolErrorFromApi(response.status, result);
    return result;
  }

  async searchWeb(input: { conversationId: string; turnId: string; request: WebSearchRequest; signal?: AbortSignal }): Promise<unknown> {
    const { signal, ...body } = input;
    const response = await this.request("/internal/web-search/search", body, this.workspaceManager.ownerFor(input.conversationId), signal)
      .catch(() => { throw new WebSearchRequestError("WEB_SEARCH_UNAVAILABLE"); });
    const result = await parseResponseBody(response);
    if (!response.ok) throw webSearchErrorFromApi(result);
    return result;
  }

  async accessOrganizationMemory(input: OrganizationMemoryApiAction & {
    conversationId: string;
    turnId: string;
    signal: AbortSignal;
  }): Promise<unknown> {
    const { signal, operation, ...body } = input;
    if (!Object.hasOwn(organizationMemoryPaths, operation)) {
      throw new OrganizationMemoryToolError("VALIDATION_ERROR", 400);
    }
    const response = await this.request(
      organizationMemoryPaths[operation],
      body,
      this.workspaceManager.ownerFor(input.conversationId),
      signal,
    );
    const value = await parseResponseBody(response);
    if (!response.ok) {
      const failure = organizationMemoryApiErrorSchema.safeParse(value);
      throw new OrganizationMemoryToolError(failure.success ? failure.data.error_code : "INTERNAL_ERROR", response.status);
    }
    return z.object({ success: z.literal(true), data: z.unknown() }).parse(value).data;
  }

  getCurrentUserInfo(input: {
    conversationId: string;
    turnId: string;
  }): Promise<unknown> {
    return this.postCurrentUserInfo(
      input,
      this.workspaceManager.ownerFor(input.conversationId),
    );
  }

  async accessConnection(input: {
    conversationId: string;
    turnId: string;
    input: ConnectionInput;
    signal?: AbortSignal;
  }): Promise<unknown> {
    const { signal, conversationId, turnId, input: operation } = input;
    const response = await this.request(
      "/internal/connections/execute",
      { conversationId, turnId, input: operation },
      this.workspaceManager.ownerFor(conversationId),
      signal,
    );
    const value = await parseResponseBody(response);
    if (!response.ok) throw connectionErrorFromApi(response.status, value);
    return value;
  }

  async browserUse(input: { conversationId: string; turnId: string; input: BrowserUseRequest; signal?: AbortSignal }): Promise<unknown> {
    const { signal, ...body } = input;
    const response = await this.request("/internal/browser-use/execute", body, this.workspaceManager.ownerFor(input.conversationId), signal);
    if (!response.ok) return browserUseFailure("BROWSER_USE_ACCESS_DENIED");
    return parseResponseBody(response);
  }

  async emitInteractiveApplicationEvent(input: {
    conversationId: string;
    projectionTurnId: string;
    runtimeGeneration: string;
    name: string;
    payload: unknown;
  }): Promise<unknown> {
    const response = await this.request(
      "/internal/application-events/emit",
      input,
      this.workspaceManager.ownerFor(input.conversationId),
    );
    const responseBody = await parseResponseBody(response);
    if (!response.ok) {
      throw new Error("interactive application event rejected");
    }
    return responseBody;
  }

  private async postArtifact(body: unknown, ownerId: string): Promise<unknown> {
    const response = await this.request(
      "/internal/file-service/register-artifact",
      body,
      ownerId,
    );
    const responseBody = await parseResponseBody(response);
    if (!response.ok) {
      throw fileServiceErrorFromApi(response.status, responseBody);
    }
    return responseBody;
  }

  private async postImageGeneration(
    body: unknown,
    ownerId: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const response = await fetchImageGeneration(
      new URL(imageGenerationInternalPath, this.apiUrl),
      this.requestOptions(imageGenerationInternalPath, body, ownerId, signal),
      this.options.fetch,
    ).catch((error: unknown) => { throw imageGenerationErrorFromTransport(error); });
    const responseBody = await readImageGenerationResponse(response);
    if (!response.ok) {
      throw imageGenerationErrorFromApi(response.status, responseBody);
    }
    return responseBody;
  }

  private async postSkillCreator(
    pathname:
      "/internal/skill-creator/preview" | "/internal/skill-creator/confirm",
    body: unknown,
    ownerId: string,
  ): Promise<unknown> {
    const response = await this.request(pathname, body, ownerId);
    const responseBody = await parseResponseBody(response);
    if (!response.ok) {
      throw skillCreatorErrorFromApi(response.status, responseBody);
    }
    return responseBody;
  }

  private async postKnowledgeSearch(
    body: unknown,
    ownerId: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const response = await this.request(
      "/internal/knowledge/search",
      body,
      ownerId,
      signal,
    );
    const responseBody = await parseResponseBody(response);
    if (!response.ok) {
      throw knowledgeSearchErrorFromApi(response.status, responseBody);
    }
    return responseBody;
  }

  private async postKnowledgeService(
    pathname:
      | "/internal/knowledge/documents"
      | "/internal/knowledge/document-markdown"
      | typeof knowledgeDownloadIssueInternalPath,
    operation: "list" | "markdown" | "download",
    body: unknown,
    ownerId: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const response = await this.request(pathname, body, ownerId, signal);
    const responseBody = await parseResponseBody(response);
    if (!response.ok) {
      throw knowledgeServiceErrorFromApi(
        operation,
        response.status,
        responseBody,
      );
    }
    return responseBody;
  }

  private async postCurrentUserInfo(
    body: unknown,
    ownerId: string,
  ): Promise<unknown> {
    const response = await this.request("/internal/current-user/info", body, ownerId);
    const responseBody = await parseResponseBody(response);
    if (!response.ok) {
      throw currentUserInfoErrorFromApi(response.status, responseBody);
    }
    return responseBody;
  }

  private startWorker(conversationId: string): void {
    if (this.stopController.signal.aborted) return;
    const worker = this.workers.get(conversationId);
    if (worker) {
      // An append can race the last empty read. Keep the recheck tracked so
      // deletion can always join it before removing the outbox.
      worker.recheck = true;
      return;
    }
    const stop = new AbortController();
    const signal = AbortSignal.any([this.stopController.signal, stop.signal]);
    const done = this.runWorker(conversationId, signal).finally(() => {
      const current = this.workers.get(conversationId);
      if (current?.stop !== stop) return;
      this.workers.delete(conversationId);
      this.deliveryWakeVersions.delete(conversationId);
      this.deliveryWaiters.delete(conversationId);
      if (!signal.aborted && current.recheck) this.startWorker(conversationId);
    });
    this.workers.set(conversationId, { done, stop, recheck: false });
  }

  private async runWorker(conversationId: string, signal: AbortSignal): Promise<void> {
    let attempt = 0;
    while (!signal.aborted) {
      const wakeVersion = this.deliveryWakeVersions.get(conversationId) ?? 0;
      try {
        const pending = await this.outbox.peekBatch(
          conversationId,
          RUNNER_EVENT_BATCH_MAX_COUNT,
          RUNNER_EVENT_BATCH_TARGET_BYTES,
        );
        const deferredIndex = pending.findIndex((entry) => this.isDeferredTerminal(entry));
        const entries = deferredIndex < 0 ? pending : pending.slice(0, deferredIndex);
        if (entries.length === 0 || signal.aborted) return;
        const acceptedCount = await this.deliver(conversationId, entries, signal);
        await this.outbox.removeBatch(entries.slice(0, acceptedCount));
        if (acceptedCount > 0) attempt = 0;
        if (acceptedCount === entries.length) continue;
      } catch {
        if (signal.aborted) return;
        if (attempt === 0 || isPowerOfTwo(attempt + 1)) {
          this.options.logger?.warn(
            {
              conversationId,
              attempt: attempt + 1,
            },
            "sanitized runner event delivery deferred",
          );
        }
      }

      attempt += 1;
      const retryBaseMs = this.options.retryBaseMs ?? 100;
      const retryMaxMs = this.options.retryMaxMs ?? 5_000;
      const backoff = Math.min(
        retryMaxMs,
        retryBaseMs * 2 ** Math.min(attempt - 1, 16),
      );
      if (wakeVersion !== (this.deliveryWakeVersions.get(conversationId) ?? 0)) continue;
      const wake = new AbortController();
      this.deliveryWaiters.set(conversationId, wake);
      try {
        await abortableDelay(backoff, AbortSignal.any([signal, wake.signal]));
      } finally {
        if (this.deliveryWaiters.get(conversationId) === wake) this.deliveryWaiters.delete(conversationId);
      }
    }
  }

  private async deliver(
    conversationId: string,
    entries: readonly RunnerEventOutboxEntry[],
    signal: AbortSignal,
  ): Promise<number> {
    const response = await this.post(
      "/internal/runner/events",
      { conversationId, events: entries.map(({ deliveryId, event }) => ({ deliveryId, event })) },
      this.workspaceManager.ownerFor(conversationId),
      signal,
    );
    const envelope = asRecord(response);
    const receipt = runnerEventBatchReceiptSchema.parse(envelope.data);
    // Only an exact prefix is removable. Reject gaps, reordered ids, unknown
    // ids and oversized receipts without deleting any durable entry.
    return acknowledgedEventCount(entries, receipt.accepted_delivery_ids);
  }

  private startMemoryUsageWorker(ownerId: string): void {
    if (
      this.stopController.signal.aborted ||
      this.memoryUsageWorkers.has(ownerId)
    ) {
      return;
    }
    const worker = this.runMemoryUsageWorker(ownerId).finally(() => {
      if (this.memoryUsageWorkers.get(ownerId) === worker) {
        this.memoryUsageWorkers.delete(ownerId);
      }
      if (!this.stopController.signal.aborted) {
        void this.memoryUsageOutbox
          .peek(ownerId)
          .then((entry) => {
            if (entry) this.startMemoryUsageWorker(ownerId);
          })
          .catch(() =>
            this.options.logger?.error(
              { ownerId },
              "failed to resume memory usage outbox",
            ),
          );
      }
    });
    this.memoryUsageWorkers.set(ownerId, worker);
  }

  private async runMemoryUsageWorker(ownerId: string): Promise<void> {
    let attempt = 0;
    while (!this.stopController.signal.aborted) {
      const entry = await this.memoryUsageOutbox.peek(ownerId);
      if (!entry) return;
      try {
        const response = asRecord(
          await this.post(
            "/internal/runner/memory-usage",
            entry.capture,
            ownerId,
          ),
        );
        const data = asRecord(response.data);
        if (typeof data.recorded !== "boolean") {
          throw new Error("memory usage acknowledgement is invalid");
        }
        await this.memoryUsageOutbox.remove(entry);
        attempt = 0;
        continue;
      } catch {
        attempt += 1;
        if (attempt === 1 || isPowerOfTwo(attempt)) {
          this.options.logger?.warn(
            {
              ownerId,
              operation: entry.capture.operation,
              attempt,
            },
            "memory usage delivery deferred",
          );
        }
      }
      const retryBaseMs = this.options.retryBaseMs ?? 100;
      const retryMaxMs = this.options.retryMaxMs ?? 5_000;
      await abortableDelay(
        Math.min(
          retryMaxMs,
          retryBaseMs * 2 ** Math.min(attempt - 1, 16),
        ),
        this.stopController.signal,
      );
    }
  }

  private async post(
    pathname: string,
    body: unknown,
    ownerId: string,
    signal?: AbortSignal,
  ): Promise<unknown> {
    const response = await this.request(pathname, body, ownerId, signal);
    const responseBody = await parseResponseBody(response);
    if (!response.ok) {
      throw new Error(
        `LinkSense internal API request failed (${response.status})`,
      );
    }
    return responseBody;
  }

  private request(
    pathname: string,
    body: unknown,
    ownerId: string,
    callerSignal?: AbortSignal,
    timeoutOverrideMs?: number,
  ): Promise<Response> {
    return (this.options.fetch ?? globalThis.fetch)(
      new URL(pathname, this.apiUrl),
      this.requestOptions(pathname, body, ownerId, callerSignal, timeoutOverrideMs),
    );
  }

  private requestOptions(
    pathname: string,
    body: unknown,
    ownerId: string,
    callerSignal?: AbortSignal,
    timeoutOverrideMs?: number,
  ) {
    const timeoutMs = timeoutOverrideMs ?? (pathname === "/internal/runner/heartbeat" || pathname === "/internal/runner/start-settled" ||
      pathname === "/internal/runner/attachments-ready"
      ? 5_000
      : pathname.startsWith("/internal/knowledge/")
      ? deriveKnowledgeSearchTimeouts(
          this.options.knowledgeSearchTimeoutMs ??
            DEFAULT_KNOWLEDGE_SEARCH_TIMEOUT_MS,
        ).workerRelayMs
      : pathname.startsWith("/internal/web-search/") ? 75_000
      : pathname === imageGenerationInternalPath
        ? imageGenerationTimeouts.workerRelayMs
      : pathname === "/internal/application-builder" || pathname === "/internal/web-sites" || pathname.startsWith("/internal/web-sites/") || pathname.startsWith("/internal/connections/") || pathname === "/internal/browser-use/execute" || pathname.startsWith("/internal/automations/") || pathname.startsWith("/internal/skills/") ? 60_000
      : pathname === "/internal/runner/process-exit"
        ? (this.options.processExitTimeoutMs ?? 150_000)
        : (this.options.requestTimeoutMs ?? 15_000));
    const bodyConversationId = body && typeof body === "object" && "conversationId" in body &&
      typeof (body as { conversationId?: unknown }).conversationId === "string"
      ? (body as { conversationId: string }).conversationId
      : undefined;
    const serviceSessionId = this.options.serviceSessionId ??
      (bodyConversationId === undefined
        ? undefined
        : this.options.serviceSessionIdForConversation?.(bodyConversationId));
    const requestSignal = AbortSignal.timeout(timeoutMs);
    const signal = AbortSignal.any([
      requestSignal,
      this.stopController.signal,
      ...(callerSignal ? [callerSignal] : []),
    ]);
    return {
      method: "POST" as const,
      ...(pathname === knowledgeDownloadInternalPath ? { redirect: "error" as const } : {}),
      headers: {
        authorization: `Bearer ${this.sharedSecret}`,
        "content-type": "application/json",
        ...(pathname === knowledgeDownloadInternalPath ? { "accept-encoding": "identity" } : {}),
        "x-linksense-owner-id": ownerId,
        ...(serviceSessionId ? { "x-linksense-service-session": serviceSessionId } : {}),
      },
      body: JSON.stringify(body),
      signal,
    };
  }
}

async function parseResponseBody(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}

export function acknowledgedEventCount(
  entries: readonly { deliveryId: string }[],
  accepted: readonly string[],
): number {
  if (accepted.some((id, index) => entries[index]?.deliveryId !== id)) {
    throw new Error("runner event batch acknowledgement is not an ordered prefix");
  }
  return accepted.length;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function runnerEventThreadId(event: LinkSenseRunnerEvent): string | null {
  if ("harness" in event) return null;
  // Preparation belongs to the local request and survives its native fork.
  if ("preparation" in event && event.preparation) return null;
  if ("method" in event) {
    const threadId = event.params.threadId;
    return typeof threadId === "string" && threadId.length > 0
      ? threadId
      : null;
  }
  return event.threadId;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function abortableDelay(
  milliseconds: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(finish, milliseconds);
    timer.unref();
    signal.addEventListener("abort", finish, { once: true });

    function finish() {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    }
  });
}

function isPowerOfTwo(value: number): boolean {
  return value > 0 && (value & (value - 1)) === 0;
}
import { ConversationReferenceRequestError } from "./conversation-reference-error.js";
