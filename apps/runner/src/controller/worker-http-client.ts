import { WORKER_HTTP_REQUEST_TIMEOUT_MS } from "@linksense/shared"

export type WorkerHttpResponse = {
  statusCode: number
  headers: Record<string, string>
  body: Buffer
}

export interface WorkerTransport {
  request(
    baseUrl: string,
    path: string,
    method: string,
    headers: Record<string, string>,
    body?: Buffer,
    timeoutMs?: number,
  ): Promise<WorkerHttpResponse>
}

export class FetchWorkerTransport implements WorkerTransport {
  constructor(private readonly timeoutMs = WORKER_HTTP_REQUEST_TIMEOUT_MS) {}

  async request(
    baseUrl: string,
    requestPath: string,
    method: string,
    headers: Record<string, string>,
    body?: Buffer,
    timeoutMs?: number,
  ): Promise<WorkerHttpResponse> {
    const endpoint = new URL(baseUrl)
    const target = new URL(requestPath, endpoint)
    if (!requestPath.startsWith("/") || target.origin !== endpoint.origin) {
      throw new Error("worker request path must stay on the worker origin")
    }
    const response = await fetch(target, {
      method,
      headers,
      ...(body && body.byteLength > 0 ? { body: body.toString("utf8") } : {}),
      redirect: "error",
      signal: AbortSignal.timeout(timeoutMs ?? this.timeoutMs),
    })
    return {
      statusCode: response.status,
      headers: Object.fromEntries(response.headers.entries()),
      body: Buffer.from(await response.arrayBuffer()),
    }
  }
}
