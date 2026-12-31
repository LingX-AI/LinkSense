import { createOpenAI } from "@ai-sdk/openai";
import { APICallError, type LanguageModelV4FunctionTool, type LanguageModelV4Message, type LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { modelIdentifierSchema, reasoningEffortSchema } from "@linksense/shared";
import { z } from "zod";

const text = z.object({ type: z.literal("text"), text: z.string() });
const file = z.object({ type: z.literal("file"), mediaType: z.string(), data: z.object({ type: z.string() }) });
const callId = { toolCallId: z.string().min(1), toolName: z.string().min(1) };
const result = z.object({ type: z.literal("tool-result"), ...callId, output: z.object({ type: z.string() }) });
const message = z.discriminatedUnion("role", [
  z.object({ role: z.literal("system"), content: z.string() }),
  z.object({ role: z.literal("user"), content: z.array(z.union([text, file])) }),
  z.object({ role: z.literal("assistant"), content: z.array(z.union([
    text, file, result, z.object({ type: z.literal("reasoning"), text: z.string() }),
    z.object({ type: z.literal("tool-call"), ...callId, input: z.unknown() }),
  ])) }),
  z.object({ role: z.literal("tool"), content: z.array(z.union([
    result, z.object({ type: z.literal("tool-approval-response"), approvalId: z.string(), approved: z.boolean() }),
  ])) }),
]);
const tool = z.object({ type: z.literal("function"), name: z.string().min(1), inputSchema: z.object({}) });
const callSchema = z.object({
  // Validate the wire format without stripping SDK metadata from messages and tool definitions.
  prompt: z.array(z.custom<LanguageModelV4Message>(value => message.safeParse(value).success)).min(1),
  tools: z.array(z.custom<LanguageModelV4FunctionTool>(value => tool.safeParse(value).success)).optional(),
  toolChoice: z.union([
    z.object({ type: z.enum(["auto", "none", "required"]) }),
    z.object({ type: z.literal("tool"), toolName: z.string().min(1) }),
  ]).optional(),
  reasoning: z.union([reasoningEffortSchema.exclude(["ultra"]), z.enum(["none", "provider-default"])]).optional(),
  maxOutputTokens: z.number().int().positive().optional(),
});

type Failure = { status: number; code: string };
const failureSchema = z.object({ error: z.object({ type: z.literal("model_gateway_error"), code: z.string() }) });

/** Bridge Harness V4 to the same local Responses endpoint as the other agents. */
export async function streamAiSdkGateway(input: {
  baseURL: string;
  token: string;
  model: unknown;
  body: unknown;
  signal: AbortSignal;
}): Promise<{ stream: AsyncIterable<LanguageModelV4StreamPart> } | Failure> {
  const model = modelIdentifierSchema.safeParse(input.model);
  const call = callSchema.safeParse(input.body);
  if (!model.success || !call.success) return { status: 400, code: "model_provider_invalid_request" };
  const { prompt, tools, toolChoice, reasoning, maxOutputTokens } = call.data;
  const provider = createOpenAI({ baseURL: input.baseURL, apiKey: input.token });
  try {
    // The request body must never override the local grant, headers or cancellation.
    return await provider.responses(model.data).doStream({
      prompt,
      ...(tools && { tools }),
      ...(toolChoice && { toolChoice }),
      ...(reasoning && { reasoning }),
      ...(maxOutputTokens && { maxOutputTokens }),
      // Custom provider aliases are outside the OpenAI model catalog.
      providerOptions: { openai: { store: false, ...(reasoning && reasoning !== "provider-default" && { forceReasoning: true }) } },
      abortSignal: input.signal,
    });
  } catch (error) {
    if (APICallError.isInstance(error) && error.statusCode) {
      const failure = failureSchema.safeParse(error.data);
      if (failure.success) return { status: error.statusCode, code: failure.data.error.code };
    }
    throw error;
  }
}
