import appStyles from "@/index.css?raw"
import sharedTokens from "@/styles/linksense-tokens.css?raw"
import { expect } from "vitest"

// The shared palette groups Web and desktop selectors in the same rule.
const rules = {
  light: /(?:^|\n):root\s*\{([^}]*)\}/u,
  dark: /(?:^|\n)\.dark(?:,[^{}]+)?\s*\{([^}]*)\}/u,
}

export function expectThemeColor(
  theme: keyof typeof rules,
  property: `--${string}`,
  token: `--ls-${string}`,
  value: `#${string}`
) {
  const rule = rules[theme]
  expect(appStyles).toContain('@import "./styles/linksense-tokens.css"')
  expect(appStyles.match(rule)?.[1]).toContain(`${property}: var(${token});`)
  expect(sharedTokens.match(rule)?.[1]).toContain(`${token}: ${value};`)
}
