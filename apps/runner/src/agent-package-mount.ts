import { constants } from "node:fs";
import { access } from "node:fs/promises";
import path from "node:path";
import type { AiHarnessKind } from "@linksense/shared";
import type { RunnerConfig } from "./config.js";

export const agentMount = "/opt/linksense/agents";
export const HARNESS_DISCOVERY_TTL_MS = 60_000;

export function dockerWorkerCodexBin(config: Pick<RunnerConfig, "LINKSENSE_AGENT_PACKAGES" | "CODEX_BIN">): string {
  return config.LINKSENSE_AGENT_PACKAGES || config.CODEX_BIN === "codex"
    ? agentMount + "/codex/bin/codex"
    : config.CODEX_BIN;
}

// Mounts can gain packages while a Worker is running. Share both pending and
// completed checks across readiness polls without blocking the event loop.
export function createAgentPackageProbe(codexBin: string): (kind: AiHarnessKind) => Promise<boolean> {
  const checks = new Map<AiHarnessKind, { until: number; result: Promise<boolean> }>();
  return (kind) => {
    if (kind === "ai-sdk") return Promise.resolve(true);
    const cached = checks.get(kind);
    const now = Date.now();
    if (cached && cached.until > now) return cached.result;
    const check = kind === "codex"
      ? access(codexBin, constants.X_OK)
      : access(path.join(agentMount, kind, ".verified.json"), constants.F_OK);
    const result = check.then(() => true, () => false);
    checks.set(kind, { until: now + 1_000, result });
    return result;
  };
}
