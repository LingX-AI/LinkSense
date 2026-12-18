import type { AiHarnessKind } from "@linksense/shared"

export const agentIdentity = {
  codex: {
    name: "Codex",
    logo: "/provider-logos/codex.svg",
    invertInDark: false,
  },
  pi: { name: "Pi", logo: "/provider-logos/pi.svg", invertInDark: true },
  dsh: {
    name: "DeepSeek Harness",
    logo: "/provider-logos/dsh.svg",
    invertInDark: true,
  },
} satisfies Record<
  AiHarnessKind,
  { name: string; logo: string; invertInDark: boolean }
>
