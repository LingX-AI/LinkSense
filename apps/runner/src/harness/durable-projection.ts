import { reusableTurn, type HarnessTurnResult } from "./turn-result.js";
import { createHash } from "node:crypto";

import { toolActivityKind } from "@linksense/ai-adapter/harness-events";
import { z } from "zod";

import {
  AI_HARNESS_TURN_FAILED,
  AI_HARNESS_OUTPUT_LIMIT,
  AI_HARNESS_NO_OUTPUT,
  RUNNER_EVENT_OUTBOX_BATCH_MAX_COUNT,
  aiHarnessKindSchema,
  harnessToolActivitySchema,
  harnessToolItemPrefix,
  runnerHarnessUsageSchema,
  type AiHarnessKind,
  type ArtifactFailureReason,
  type ArtifactReference,
  type HarnessActivity,
  type HarnessGoalOutcome,
  type HarnessToolOutcome,
  type HarnessToolPreview,
  type ModelGatewayFailureCode,
  type RunnerHarnessTurnEvent,
  type RunnerHarnessUsage,
} from "@linksense/shared";

import type {
  RunnerEventOutboxDeliveryInput,
  RunnerEventOutboxEntry,
} from "../workspace/event-outbox.js";
import { harnessTextChunks, maxHarnessDeltaCharacters, toolCallKey } from "./protocol.js";

const terminalStatusSchema = z.enum(["completed", "interrupted", "failed"]);
type TerminalStatus = z.infer<typeof terminalStatusSchema>;

const durableProjectionStateSchema = z.strictObject({
  schema_version: z.literal(1),
  harness: aiHarnessKindSchema,
  runtimeGeneration: z.uuid(),
  turnId: z.uuid(),
  submissionId: z.string().min(1).max(240).nullable(),
  confirmedText: z.string().max(10_000_000),
  activityIndex: z.number().int().positive().optional(),
  accountedTextDeliveryIds: z.array(z.uuid()).max(100_000),
  tools: z.record(
    z.string(),
    z.strictObject({
      activity: harnessToolActivitySchema,
      started: z.boolean(),
      completed: z.boolean(),
    }),
  ),
  completedMessageDeliveryId: z.uuid().nullable(),
  terminal: z
    .strictObject({
      deliveryId: z.uuid(),
      status: terminalStatusSchema,
      reusable: z.literal(true).optional(),
    })
    .nullable(),
  usageDeliveryIds: z.array(z.uuid()).max(10_000),
});
export type DurableProjectionState = z.infer<typeof durableProjectionStateSchema>;

export interface DurableEventProjectionSink {
  publishBatchWithDeliveryIds(
    conversationId: string,
    deliveries: readonly RunnerEventOutboxDeliveryInput[],
    persistWatermark?: () => Promise<void>,
  ): Promise<void>;
  readDurableProjection(
    conversationId: string,
    key: string,
  ): Promise<unknown | null>;
  writeDurableProjection(
    conversationId: string,
    key: string,
    value: unknown,
  ): Promise<void>;
  listPendingEvents(conversationId: string): Promise<RunnerEventOutboxEntry[]>;
}

export type DurableTurnProjectorOptions = {
  conversationId: string;
  harness: AiHarnessKind;
  runtimeGeneration: string;
  turnId: string;
  submissionId?: string | null | undefined;
  bindingLeaseEpoch?: number | undefined;
  sink: DurableEventProjectionSink;
};

/**
 * Start writing on the first delta. While storage is busy only the latest
 * cumulative prefix needs to wait: the projector derives its unconfirmed suffix.
 * Backpressure bounds read-ahead to one chunk plus the current SDK part.
 */
export class DurableTextBuffer {
  private fullText = "";
  private submittedLength = 0;
  private writing: Promise<void> | undefined;

  constructor(
    private readonly write: (prefix: string) => Promise<void>,
    private readonly onFailure: () => void,
  ) {}

  append(delta: string): Promise<void> | undefined {
    if (!delta) return;
    this.fullText += delta;
    if (!this.writing) {
      this.writing = this.drain();
      // A blocked reader must also wake on a failed write. Keep the original
      // rejection for the next boundary so a failed draft cannot finish.
      void this.writing.catch(this.onFailure);
    }
    if (this.fullText.length - this.submittedLength >= maxHarnessDeltaCharacters) return this.writing;
  }

  flush(): Promise<void> | undefined {
    return this.writing;
  }

  private async drain(): Promise<void> {
    while (this.submittedLength < this.fullText.length) {
      this.submittedLength = this.fullText.length;
      await this.write(this.fullText);
    }
    this.writing = undefined;
  }
}

/** Stable RFC 4122-shaped UUID derived from a semantic durable projection key. */
export function durableDeliveryId(key: string): string {
  const bytes = createHash("sha256")
    .update("linksense-durable-projection-v1\0")
    .update(key)
    .digest()
    .subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x50;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Projects one durable AI SDK turn into the existing LinkSense runner event
 * outbox. Semantic delivery ids and a confirmed-text watermark make replays
 * after Controller restarts non-duplicating: already projected prefixes are
 * never emitted again, tool/status events are keyed by tool call id or terminal
 * state, and usage is keyed by the gateway request id.
 */
export class DurableTurnProjector {
  readonly key: string;
  private disposed = false;
  private readonly options: DurableTurnProjectorOptions;
  private state: DurableProjectionState;

  private constructor(options: DurableTurnProjectorOptions, state: DurableProjectionState) {
    this.options = options;
    this.key = durableProjectionKey(options);
    this.state = state;
  }

  static async open(options: DurableTurnProjectorOptions): Promise<DurableTurnProjector> {
    const key = durableProjectionKey(options);
    const persisted = await options.sink.readDurableProjection(options.conversationId, key);
    const base: DurableProjectionState = persisted === null
      ? {
          schema_version: 1,
          harness: options.harness,
          runtimeGeneration: z.uuid().parse(options.runtimeGeneration),
          turnId: z.uuid().parse(options.turnId),
          submissionId: options.submissionId ?? null,
          confirmedText: "",
          accountedTextDeliveryIds: [],
          tools: {},
          completedMessageDeliveryId: null,
          terminal: null,
          usageDeliveryIds: [],
        }
      : (() => {
          const parsed = durableProjectionStateSchema.parse(persisted);
          if (
            parsed.harness !== options.harness ||
            parsed.runtimeGeneration !== options.runtimeGeneration ||
            parsed.turnId !== options.turnId
          ) {
            throw new Error("durable projection state identity mismatch");
          }
          return parsed;
        })();
    const projector = new DurableTurnProjector(options, base);
    await projector.reconcilePendingOutbox();
    return projector;
  }

  get confirmedText(): string {
    return this.state.confirmedText;
  }

  get terminalStatus(): TerminalStatus | null {
    return this.state.terminal?.status ?? null;
  }

  get reusable(): boolean {
    return this.terminalStatus === "completed" || this.state.terminal?.reusable === true;
  }

  snapshot(): DurableProjectionState {
    return durableProjectionStateSchema.parse(this.state);
  }

  /** Adds only the suffix beyond the already confirmed text prefix. */
  async pushText(fullText: string, itemId = this.state.turnId): Promise<void> {
    this.assertOpen();
    if (this.state.completedMessageDeliveryId || this.state.terminal) return;
    const confirmed = this.state.confirmedText;
    if (fullText.length < confirmed.length) {
      if (confirmed.startsWith(fullText)) return;
      throw new Error("durable text diverged from projected prefix");
    }
    if (!fullText.startsWith(confirmed)) {
      throw new Error("durable text diverged from projected prefix");
    }
    if (fullText.length === confirmed.length) return;
    let start = confirmed.length;
    const batch: RunnerEventOutboxDeliveryInput[] = [];
    for (const delta of harnessTextChunks(fullText.slice(start))) {
      const end = start + delta.length;
      const deliveryId = durableDeliveryId(`text-delta:${this.identity()}:${start}:${end}`);
      batch.push({
        deliveryId,
        event: {
          harness: this.options.harness,
          turnId: this.state.turnId,
          runtimeGeneration: this.state.runtimeGeneration,
          ...this.bindingEpochField(),
          eventType: "conversation.message.delta",
          visibility: "user_visible",
          payload: { schema_version: 1, item_id: itemId, delta },
        },
      });
      start = end;
      if (batch.length === RUNNER_EVENT_OUTBOX_BATCH_MAX_COUNT || end === fullText.length) {
        const deliveries = batch.splice(0);
        await this.options.sink.publishBatchWithDeliveryIds(this.options.conversationId, deliveries, async () => {
          this.state.accountedTextDeliveryIds.push(...deliveries.map(entry => entry.deliveryId));
          this.state.confirmedText = fullText.slice(0, end);
          await this.persist();
        });
      }
    }
  }

  async activity(payload: HarnessActivity): Promise<void> {
    this.assertOpen();
    if (this.state.terminal || this.state.completedMessageDeliveryId || payload.index <= (this.state.activityIndex ?? 0)) return;
    const deliveryId = durableDeliveryId(`activity:${this.identity()}:${payload.index}`);
    const event: RunnerHarnessTurnEvent = {
      harness: this.options.harness, turnId: this.state.turnId,
      runtimeGeneration: this.state.runtimeGeneration, ...this.bindingEpochField(),
      eventType: "conversation.harness.activity", visibility: "user_collapsed", payload,
    };
    await this.options.sink.publishBatchWithDeliveryIds(this.options.conversationId, [{ deliveryId, event }]);
    this.state.activityIndex = payload.index;
    await this.persist();
  }

  async toolStarted(rawId: string, toolName: string, preview?: HarnessToolPreview, step?: number, artifactRef?: ArtifactReference): Promise<void> {
    const toolCallId = toolCallKey(rawId);
    this.assertOpen();
    const existing = this.state.tools[toolCallId];
    if (this.state.terminal || existing?.started || existing?.completed) return;
    const activity = toolActivityKind(toolName);
    const deliveryId = durableDeliveryId(`tool-started:${this.identity()}:${toolCallId}`);
    const event: RunnerHarnessTurnEvent = {
      harness: this.options.harness,
      turnId: this.state.turnId,
      runtimeGeneration: this.state.runtimeGeneration,
      ...this.bindingEpochField(),
      eventType: "conversation.tool.started",
      visibility: "user_visible",
      payload: { schema_version: 1, item_id: harnessToolItemPrefix + toolCallId, activity,
        ...(step ? { step } : {}), ...(preview ? { preview } : {}), ...(artifactRef ? { artifact_ref: artifactRef } : {}) },
    };
    await this.options.sink.publishBatchWithDeliveryIds(this.options.conversationId, [{ deliveryId, event }]);
    this.state.tools[toolCallId] = { activity, started: true, completed: false };
    await this.persist();
  }

  async toolCompleted(rawId: string, toolName: string, outcome: HarnessToolOutcome = "completed", failure?: ArtifactFailureReason, imageFileId?: string): Promise<void> {
    const toolCallId = toolCallKey(rawId);
    this.assertOpen();
    const existing = this.state.tools[toolCallId];
    if (this.state.terminal || existing?.completed) return;
    const activity = existing?.activity ?? toolActivityKind(toolName);
    const deliveryId = durableDeliveryId(`tool-completed:${this.identity()}:${toolCallId}`);
    const event: RunnerHarnessTurnEvent = {
      harness: this.options.harness,
      turnId: this.state.turnId,
      runtimeGeneration: this.state.runtimeGeneration,
      ...this.bindingEpochField(),
      eventType: "conversation.tool.completed",
      visibility: "user_visible",
      payload: { schema_version: 1, item_id: harnessToolItemPrefix + toolCallId, activity, outcome,
        ...(imageFileId ? { image_file_id: imageFileId } : {}),
        ...(failure ? { artifact_failure: failure } : {}) },
    };
    await this.options.sink.publishBatchWithDeliveryIds(this.options.conversationId, [{ deliveryId, event }]);
    this.state.tools[toolCallId] = { activity, started: existing?.started ?? true, completed: true };
    await this.persist();
  }

  /** Records one measured gateway request; retries with the same request id are idempotent. */
  async usage(rawMeasurement: RunnerHarnessUsage): Promise<void> {
    this.assertOpen();
    const measurement = runnerHarnessUsageSchema.parse(rawMeasurement);
    const deliveryId = durableDeliveryId(`usage:${measurement.request_id}`);
    if (this.state.usageDeliveryIds.includes(deliveryId)) return;
    const event: RunnerHarnessTurnEvent = {
      harness: this.options.harness,
      turnId: this.state.turnId,
      runtimeGeneration: this.state.runtimeGeneration,
      ...this.bindingEpochField(),
      eventType: "linksense/harness/usage",
      visibility: "internal_sanitized",
      payload: measurement,
    };
    await this.options.sink.publishBatchWithDeliveryIds(this.options.conversationId, [{ deliveryId, event }]);
    this.state.usageDeliveryIds.push(deliveryId);
    await this.persist();
  }

  /**
   * Includes the final or explicitly partial message and emits the terminal
   * status once. A turn that already reached a terminal state is never changed.
   */
  async complete(
    finalText: string | null,
    status: TerminalStatus,
    options: {
      streamText?: boolean;
      itemId?: string;
      goalOutcome?: HarnessGoalOutcome | undefined;
      modelFailure?: ModelGatewayFailureCode | undefined;
      result?: HarnessTurnResult | undefined;
    } = {},
  ): Promise<boolean> {
    this.assertOpen();
    if (this.state.terminal) {
      return this.state.terminal.status === status;
    }
    const result = options.result?.status === status ? options.result : undefined;
    const partial = result?.failure === AI_HARNESS_OUTPUT_LIMIT;
    if ((status === "completed" || partial || reusableTurn(result)) && finalText !== null && this.state.completedMessageDeliveryId === null) {
      // A retraction replaces the draft through message.completed. Only an
      // extension of the confirmed prefix can also be emitted as a delta.
      const segmented = options.itemId !== undefined && options.itemId !== this.state.turnId;
      if (!segmented && options.streamText !== false && finalText.startsWith(this.state.confirmedText)) {
        await this.pushText(finalText, options.itemId);
      }
      const deliveryId = durableDeliveryId(`message-completed:${this.identity()}:${this.state.turnId}`);
      const event: RunnerHarnessTurnEvent = {
        harness: this.options.harness,
        turnId: this.state.turnId,
        runtimeGeneration: this.state.runtimeGeneration,
        ...this.bindingEpochField(),
        eventType: "conversation.message.completed",
        visibility: "user_visible",
        payload: { schema_version: 1, item_id: options.itemId ?? this.state.turnId, text: finalText, ...(partial ? { partial: true } : {}) },
      };
      await this.options.sink.publishBatchWithDeliveryIds(this.options.conversationId, [{ deliveryId, event }]);
      this.state.completedMessageDeliveryId = deliveryId;
      // The replay cursor covers all streamed segments, including commentary.
      if (!segmented) this.state.confirmedText = finalText;
      await this.persist();
    }
    const terminalDeliveryId = durableDeliveryId(`status:${this.identity()}:${status}`);
    const terminalEvent: RunnerHarnessTurnEvent = {
      harness: this.options.harness,
      turnId: this.state.turnId,
      runtimeGeneration: this.state.runtimeGeneration,
      ...this.bindingEpochField(),
      eventType: "conversation.status.changed",
      visibility: "user_visible",
      payload: {
        schema_version: 1,
        turn_status: status,
        ...(status === "completed" && options.goalOutcome ? { goal_outcome: options.goalOutcome } : {}),
        ...(result ? { finish_reason: result.reason } : {}),
        ...(partial && reusableTurn(result) ? { can_continue: true } : {}),
        ...(status === "failed" ? { error_code: result?.failure ?? options.modelFailure ?? AI_HARNESS_TURN_FAILED } : {}),
      },
    };
    await this.options.sink.publishBatchWithDeliveryIds(this.options.conversationId, [{
      deliveryId: terminalDeliveryId,
      event: terminalEvent,
    }]);
    this.state.terminal = { deliveryId: terminalDeliveryId, status, ...(reusableTurn(result) ? { reusable: true } : {}) };
    await this.persist();
    return true;
  }

  async fail(): Promise<boolean> {
    return this.complete(null, "failed");
  }

  private bindingEpochField(): { bindingLeaseEpoch?: number } {
    return this.options.bindingLeaseEpoch === undefined
      ? {}
      : { bindingLeaseEpoch: this.options.bindingLeaseEpoch };
  }

  private identity(): string {
    return `${this.options.harness}:${this.state.runtimeGeneration}:${this.state.turnId}`;
  }

  private assertOpen(): void {
    if (this.disposed) throw new Error("durable turn projector is closed");
  }

  private async persist(): Promise<void> {
    await this.options.sink.writeDurableProjection(
      this.options.conversationId,
      this.key,
      this.snapshot(),
    );
  }

  private async reconcilePendingOutbox(): Promise<void> {
    const pending = await this.options.sink.listPendingEvents(this.options.conversationId);
    if (!pending.length) return;
    const accounted = new Set(this.state.accountedTextDeliveryIds);
    let changed = false;
    for (const entry of pending) {
      const event = entry.event;
      if (!("harness" in event)) continue;
      if (
        event.harness !== this.options.harness ||
        event.runtimeGeneration !== this.state.runtimeGeneration ||
        event.turnId !== this.state.turnId
      ) continue;
      const deliveryId = entry.deliveryId.toLowerCase();
      switch (event.eventType) {
        case "conversation.harness.activity":
          if (event.payload.index > (this.state.activityIndex ?? 0)) {
            this.state.activityIndex = event.payload.index;
            changed = true;
          }
          break;
        case "conversation.message.delta":
          if (!accounted.has(deliveryId)) {
            accounted.add(deliveryId);
            this.state.confirmedText += event.payload.delta;
            this.state.accountedTextDeliveryIds.push(deliveryId);
            changed = true;
          }
          break;
        case "conversation.message.completed":
          if (this.state.completedMessageDeliveryId === null) {
            this.state.completedMessageDeliveryId = deliveryId;
            if (event.payload.item_id === this.state.turnId) this.state.confirmedText = event.payload.text;
            changed = true;
          }
          break;
        case "conversation.tool.started": {
          const toolCallId = toolCallIdFromItemId(event.payload.item_id);
          if (toolCallId !== null && !this.state.tools[toolCallId]?.started) {
            this.state.tools[toolCallId] = {
              activity: event.payload.activity,
              started: true,
              completed: this.state.tools[toolCallId]?.completed ?? false,
            };
            changed = true;
          }
          break;
        }
        case "conversation.tool.completed": {
          const toolCallId = toolCallIdFromItemId(event.payload.item_id);
          if (toolCallId !== null && !this.state.tools[toolCallId]?.completed) {
            this.state.tools[toolCallId] = {
              activity: this.state.tools[toolCallId]?.activity ?? event.payload.activity,
              started: this.state.tools[toolCallId]?.started ?? true,
              completed: true,
            };
            changed = true;
          }
          break;
        }
        case "conversation.status.changed":
          if (this.state.terminal === null) {
            this.state.terminal = {
              deliveryId, status: event.payload.turn_status,
              ...(event.payload.can_continue || event.payload.error_code === AI_HARNESS_NO_OUTPUT ? { reusable: true } : {}),
            };
            changed = true;
          }
          break;
        case "linksense/harness/usage":
          if (!this.state.usageDeliveryIds.includes(deliveryId)) {
            this.state.usageDeliveryIds.push(deliveryId);
            changed = true;
          }
          break;
      }
    }
    if (changed) await this.persist();
  }
}

export async function openDurableTurnProjector(
  options: DurableTurnProjectorOptions,
): Promise<DurableTurnProjector> {
  return DurableTurnProjector.open(options);
}

function durableProjectionKey(options: {
  harness: string;
  runtimeGeneration: string;
  turnId: string;
}): string {
  return `${options.harness}-${z.uuid().parse(options.runtimeGeneration)}-${z.uuid().parse(options.turnId)}`.toLowerCase();
}

function toolCallIdFromItemId(itemId: string): string | null {
  return itemId.startsWith(harnessToolItemPrefix) ? toolCallKey(itemId.slice(harnessToolItemPrefix.length)) : null;
}
