import type { AgentRuntimeStatus } from "@linksense/shared"

export const agentRuntimeFixture: AgentRuntimeStatus = {
  current: {
    version: "1.0.0",
    components: {
      specification: "1.0.0",
      adapters: { codex: "1.0.1", pi: "1.0.2", dsh: "1.0.3" },
      runtimes: { codex: "0.170.1", pi: "1.9.0", dsh: "0.2.2-rc.5" },
      agUi: "1.0",
    },
  },
  latest: null,
  previous: null,
  supported: true,
  phase: "idle",
  target: null,
  remaining_workers: 0,
  checked_at: "2026-12-14T00:00:00.000Z",
  auto_check: true,
  auto_install: false,
  error: null,
  history: [],
}
