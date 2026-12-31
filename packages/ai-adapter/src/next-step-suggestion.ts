import { createOpenAI } from "@ai-sdk/openai";
import { generateText } from "ai";

export interface SuggestionMessage {
  role: "user" | "assistant";
  text: string;
}

export interface NextStepSuggestionInput {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: readonly SuggestionMessage[];
  signal: AbortSignal;
}

const MAX_SUGGESTION_LENGTH = 240;

export function buildNextStepSuggestionPrompt(messages: readonly SuggestionMessage[]): string {
  const transcript = messages
    .slice(-8)
    .map(message => `${message.role === "user" ? "User" : "Assistant"}: ${message.text}`)
    .join("\n\n");
  return [
    "Suggest the single most useful next action for the user to take in this conversation.",
    "Return only one concise, actionable sentence. Do not add a bullet, numbering, quote, markdown, explanation, or question.",
    "Use the conversation context below. Do not invent completed work or claim that an action was performed.",
    "",
    transcript,
  ].join("\n");
}

export async function generateNextStepSuggestion(input: NextStepSuggestionInput): Promise<string | null> {
  if (!input.messages.length) return null;
  const result = await generateText({
    model: createOpenAI({
      name: "linksense-suggestion",
      baseURL: input.baseUrl,
      apiKey: input.apiKey,
    }).responses(input.model),
    prompt: buildNextStepSuggestionPrompt(input.messages),
    // Reasoning models spend output tokens thinking before they emit the short suggestion.
    maxOutputTokens: 1024,
    maxRetries: 0,
    abortSignal: input.signal,
    providerOptions: { openai: { store: false } },
  });
  return cleanSuggestion(result.text);
}

export function cleanSuggestion(value: string): string | null {
  const text = (value
    .replace(/```[\s\S]*?```/gu, "")
    .split(/\r?\n/u)[0] ?? "")
    .replace(/^\s*(?:[-*•]|\d+[.)])\s*/u, "")
    .replace(/^\s*["'“”‘’]|["'“”‘’]\s*$/gu, "")
    .replace(/\s+/gu, " ")
    .trim()
    .slice(0, MAX_SUGGESTION_LENGTH)
    .trim();
  return text.length >= 3 ? text : null;
}
