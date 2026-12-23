import type { KnowledgeSearchCapability } from "@linksense/shared"
import type { KnowledgeHealthComponent } from "../knowledge-processing/health.js"

type KnowledgeSearchHealthSnapshot = {
  checked_at: string
  embedding_model: Pick<KnowledgeHealthComponent, "status" | "reason_code">
  knowledge_search_and_indexing: Pick<KnowledgeHealthComponent, "status" | "reason_code">
}

export function createNotInstalledKnowledgeSearchCapability(
  now: () => number = Date.now,
): KnowledgeSearchCapability {
  return {
    status: "not_installed",
    reason_code: "KNOWLEDGE_NOT_INSTALLED",
    checked_at: new Date(now()).toISOString(),
  }
}

/**
 * Maps the internal health snapshot to the deliberately small public contract.
 * External endpoints, credentials, model names, latency and raw failure details
 * must never cross this boundary.
 */
export function mapKnowledgeSearchCapability(
  health: KnowledgeSearchHealthSnapshot,
): KnowledgeSearchCapability {
  const required = [health.embedding_model, health.knowledge_search_and_indexing]
  if (required.every(({ status, reason_code }) => status === "available" && reason_code === null)) {
    return {
      status: "available",
      reason_code: null,
      checked_at: health.checked_at,
    }
  }
  return {
    status: "unavailable",
    reason_code:
      required.some(({ reason_code }) => reason_code === "EMBEDDING_DIMENSION_MISMATCH")
        ? "EMBEDDING_DIMENSION_MISMATCH"
        : "KNOWLEDGE_SEARCH_UNAVAILABLE",
    checked_at: health.checked_at,
  }
}

/** Use the health probe's cache so a refresh also replaces the public result. */
export class KnowledgeSearchCapabilityReader {
  constructor(private readonly checkHealth: () => Promise<KnowledgeSearchHealthSnapshot>) {}

  async read(): Promise<KnowledgeSearchCapability> {
    return mapKnowledgeSearchCapability(await this.checkHealth())
  }
}
