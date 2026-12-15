import type { AiHarnessKind } from "@linksense/shared"

export const agentIdentity = {
  codex: { name: "Codex", logo: "/provider-logos/codex.svg" },
  pi: { name: "Pi", logo: "/provider-logos/pi.svg" },
  dsh: { name: "DeepSeek Harness", logo: "/provider-logos/dsh.svg" },
  claude: { name: "Claude Agent", logo: "/provider-logos/claude.svg" },
} satisfies Record<AiHarnessKind, { name: string; logo: string }>
