/**
 * Both SDKs require numeric model metadata. The context window is only a
 * physical ceiling when provider capabilities are unknown. The gateway removes
 * that placeholder and computes the request budget after assembling the input.
 */
export function harnessModelLimits(settings: {
  contextWindow?: number | undefined;
  maxOutputTokens?: number | undefined;
}): { contextWindow: number; maxTokens: number } {
  const contextWindow = settings.contextWindow ?? Math.max(128_000, settings.maxOutputTokens ?? 0);
  return { contextWindow, maxTokens: Math.min(contextWindow, settings.maxOutputTokens ?? contextWindow) };
}
