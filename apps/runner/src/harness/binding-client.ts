import { z } from "zod";

import {
  runnerHarnessSessionAdvanceResultSchema,
  runnerHarnessSessionAttachResultSchema,
  runnerHarnessSessionClaimResultSchema,
  runnerHarnessSessionReleaseResultSchema,
  runnerHarnessSessionReserveResultSchema,
  runnerHarnessSessionRouteResultSchema,
  runnerHarnessRecoveryRuntimeSchema,
  runnerHarnessPendingRunResultSchema,
  runtimeServiceSessionHeader,
  type RunnerHarnessPendingRunInput,
  type RunnerHarnessPendingRunResult,
  type RunnerHarnessSessionAdvanceInput,
  type RunnerHarnessSessionAdvanceResult,
  type RunnerHarnessSessionAttachInput,
  type RunnerHarnessSessionAttachResult,
  type RunnerHarnessSessionClaimInput,
  type RunnerHarnessSessionClaimResult,
  type RunnerHarnessRecoveryRuntime,
  type RunnerHarnessSessionRecoverInput,
  type RunnerHarnessSessionReleaseInput,
  type RunnerHarnessSessionReleaseResult,
  type RunnerHarnessSessionReserveInput,
  type RunnerHarnessSessionReserveResult,
  type RunnerHarnessSessionRouteInput,
  type RunnerHarnessSessionRouteResult,
} from "@linksense/shared";

export class HarnessBindingClientError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly errorCode?: string,
  ) {
    super(message);
    this.name = "HarnessBindingClientError";
  }
}

export interface HarnessBindingClientLike {
  probe(): Promise<void>;
  pendingRun(input: RunnerHarnessPendingRunInput): Promise<RunnerHarnessPendingRunResult>;
  reserve(
    input: RunnerHarnessSessionReserveInput,
  ): Promise<RunnerHarnessSessionReserveResult>;
  attach(
    input: RunnerHarnessSessionAttachInput,
  ): Promise<RunnerHarnessSessionAttachResult>;
  advance(
    input: RunnerHarnessSessionAdvanceInput,
  ): Promise<RunnerHarnessSessionAdvanceResult>;
  claim(
    input: RunnerHarnessSessionClaimInput,
  ): Promise<RunnerHarnessSessionClaimResult>;
  release(
    input: RunnerHarnessSessionReleaseInput,
  ): Promise<RunnerHarnessSessionReleaseResult>;
}

export type HarnessBindingHttpClientOptions = {
  apiBaseUrl: string;
  sharedSecret: string;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

const envelopeSchema = z.object({
  success: z.literal(true),
  data: z.unknown(),
});

const errorEnvelopeSchema = z.object({
  success: z.literal(false),
  error_code: z.string().optional(),
});

/** Runner-side client for the API-owned binding routes from T3. */
export class HarnessBindingHttpClient implements HarnessBindingClientLike {
  private readonly apiBaseUrl: string;
  private readonly sharedSecret: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: HarnessBindingHttpClientOptions) {
    this.apiBaseUrl = options.apiBaseUrl.endsWith("/")
      ? options.apiBaseUrl
      : `${options.apiBaseUrl}/`;
    this.sharedSecret = options.sharedSecret;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async probe(): Promise<void> {
    const response = await this.request(
      "GET",
      "/internal/runner/agent-runtime?refresh=false",
      undefined,
    );
    if (!response.ok) {
      throw new HarnessBindingClientError(
        response.status,
        "LinkSense API binding probe failed",
      );
    }
  }

  async route(input: RunnerHarnessSessionRouteInput): Promise<RunnerHarnessSessionRouteResult> {
    return this.post(
      "/internal/runner/harness-sessions/route",
      input,
      runnerHarnessSessionRouteResultSchema,
    );
  }

  async pendingRun(input: RunnerHarnessPendingRunInput): Promise<RunnerHarnessPendingRunResult> {
    return this.post(
      "/internal/runner/harness-sessions/pending-run",
      input,
      runnerHarnessPendingRunResultSchema,
    );
  }

  async recover(input: RunnerHarnessSessionRecoverInput): Promise<RunnerHarnessRecoveryRuntime> {
    return this.post(
      "/internal/runner/harness-sessions/recover",
      input,
      runnerHarnessRecoveryRuntimeSchema,
    );
  }

  async reserve(
    input: RunnerHarnessSessionReserveInput,
  ): Promise<RunnerHarnessSessionReserveResult> {
    return this.post(
      "/internal/runner/harness-sessions/reserve",
      input,
      runnerHarnessSessionReserveResultSchema,
    );
  }

  async attach(
    input: RunnerHarnessSessionAttachInput,
  ): Promise<RunnerHarnessSessionAttachResult> {
    return this.post(
      "/internal/runner/harness-sessions/attach",
      input,
      runnerHarnessSessionAttachResultSchema,
    );
  }

  async advance(
    input: RunnerHarnessSessionAdvanceInput,
  ): Promise<RunnerHarnessSessionAdvanceResult> {
    return this.post(
      "/internal/runner/harness-sessions/advance",
      input,
      runnerHarnessSessionAdvanceResultSchema,
    );
  }

  async claim(
    input: RunnerHarnessSessionClaimInput,
  ): Promise<RunnerHarnessSessionClaimResult> {
    return this.post(
      "/internal/runner/harness-sessions/claim",
      input,
      runnerHarnessSessionClaimResultSchema,
    );
  }

  async release(
    input: RunnerHarnessSessionReleaseInput,
  ): Promise<RunnerHarnessSessionReleaseResult> {
    return this.post(
      "/internal/runner/harness-sessions/release",
      input,
      runnerHarnessSessionReleaseResultSchema,
    );
  }

  private async post<T>(
    path: string,
    body: unknown,
    schema: z.ZodType<T>,
  ): Promise<T> {
    const response = await this.request("POST", path, body);
    const payload = await parseJson(response);
    if (!response.ok) {
      const parsedError = errorEnvelopeSchema.safeParse(payload);
      throw new HarnessBindingClientError(
        response.status,
        parsedError.success
          ? `LinkSense API rejected binding request: ${parsedError.data.error_code ?? "UNKNOWN"}`
          : "LinkSense API rejected binding request",
        parsedError.data?.error_code,
      );
    }
    const envelope = envelopeSchema.safeParse(payload);
    if (!envelope.success) {
      throw new HarnessBindingClientError(
        response.status,
        "LinkSense API returned an invalid binding envelope",
      );
    }
    const parsed = schema.safeParse(envelope.data.data);
    if (!parsed.success) {
      throw new HarnessBindingClientError(
        response.status,
        "LinkSense API returned an invalid binding payload",
      );
    }
    return parsed.data;
  }

  private async request(
    method: "GET" | "POST",
    path: string,
    body: unknown,
  ): Promise<Response> {
    const input = body as
      | {
          ownerId?: string;
          serviceSessionId?: string;
        }
      | undefined;
    const headers: Record<string, string> = {
      authorization: `Bearer ${this.sharedSecret}`,
      ...(input?.ownerId ? { "x-linksense-owner-id": input.ownerId } : {}),
    };
    if (input?.serviceSessionId) {
      headers[runtimeServiceSessionHeader] = input.serviceSessionId;
    }
    if (body) headers["content-type"] = "application/json";
    try {
      return await this.fetchImpl(new URL(path, this.apiBaseUrl), {
        method,
        headers,
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      throw new HarnessBindingClientError(
        0,
        error instanceof Error
          ? `LinkSense API binding request failed: ${error.name}`
          : "LinkSense API binding request failed",
      );
    }
  }
}

async function parseJson(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return null;
  }
}