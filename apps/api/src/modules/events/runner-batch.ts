import {
  isRunnerTextDeltaEvent,
  runnerTextDeltaBatchKey,
  type RunnerTextDeltaEvent,
} from "@linksense/shared";
import type { RunnerEventBatch } from "./service.js";

export async function projectRunnerEventBatch<Entry extends RunnerEventBatch["events"][number]>(
  events: readonly Entry[],
  project: (entry: Entry, text: Array<{ deliveryId: string; event: RunnerTextDeltaEvent }>) => Promise<boolean>,
  onPartialFailure: (error: unknown, deliveryId: string) => void,
): Promise<string[]> {
  const accepted: string[] = [];
  let carriedBoundary: { index: number; key: string | null } | undefined;
  for (let index = 0; index < events.length;) {
    const first = events[index];
    if (!first) break;
    const text: Array<{ deliveryId: string; event: RunnerTextDeltaEvent }> = [];
    if (isRunnerTextDeltaEvent(first.event)) {
      const key = carriedBoundary?.index === index
        ? carriedBoundary.key
        : runnerTextDeltaBatchKey(first.event);
      carriedBoundary = undefined;
      if (key !== null) {
        text.push({ deliveryId: first.deliveryId, event: first.event });
        for (let nextIndex = index + 1; nextIndex < events.length; nextIndex++) {
          const next = events[nextIndex];
          if (!next || !isRunnerTextDeltaEvent(next.event)) break;
          const nextKey = runnerTextDeltaBatchKey(next.event);
          if (nextKey !== key) {
            carriedBoundary = { index: nextIndex, key: nextKey };
            break;
          }
          text.push({ deliveryId: next.deliveryId, event: next.event });
        }
      }
    }
    const entries = events.slice(index, index + Math.max(1, text.length));
    try {
      if (!await project(first, text)) break;
      accepted.push(...entries.map(entry => entry.deliveryId));
      index += entries.length;
    } catch (error) {
      if (accepted.length === 0) throw error;
      onPartialFailure(error, first.deliveryId);
      break;
    }
  }
  return accepted;
}
