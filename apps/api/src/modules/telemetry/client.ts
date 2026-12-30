import type { TelemetryStatus } from "@linksense/shared"
import { z } from "zod"

const proof = z.string().regex(/^[0-9a-f]{64}$/u)
const permitResponse = z.strictObject({ permit: proof, expires: z.int().positive() })
const registrationResponse = z.strictObject({ receipt: proof })
const withdrawalResponse = z.strictObject({ receipt: proof.nullable() })

// No configurable destination or redirects: the bearer is scoped to this service.
export class StatisticsClient {
  constructor(private readonly transport: typeof fetch = fetch) {}

  private async send(
    method: "POST" | "PUT" | "DELETE", endpoint: "permits" | "registrations" | "heartbeat" | "registration",
    token: string, data: object, signal: AbortSignal,
  ): Promise<Response> {
    signal.throwIfAborted()
    return this.transport(`https://linksense.org/api/stats/v1/${endpoint}/`, {
      method, body: JSON.stringify(data), redirect: "error", credentials: "omit", cache: "no-store",
      headers: { "content-type": "application/json", authorization: "Bearer " + token },
      signal: AbortSignal.any([signal, AbortSignal.timeout(4_000)]),
    })
  }

  async report(
    preview: TelemetryStatus["preview"], token: string, receipt: string | null,
    registered: boolean, check: () => Promise<boolean>, signal: AbortSignal,
  ): Promise<string> {
    if (!preview.id || !await check()) throw new Error("Inactive authorization")
    if (registered && receipt) {
      const response = await this.send("PUT", "heartbeat", token, preview, signal)
      if (response.status === 204) return receipt
      await response.body?.cancel()
      if (response.status !== 403 || !await check()) throw new Error("Heartbeat unavailable")
    }
    const permit = await this.send("POST", "permits", token, { id: preview.id }, signal)
    if (permit.status !== 200) throw new Error("Authorization unavailable")
    const grant = permitResponse.parse(await permit.json())
    if (!await check()) throw new Error("Inactive authorization")
    const registeredResponse = await this.send("POST", "registrations", token, {
      ...preview, permit: grant.permit, ...(receipt ? { receipt } : {}),
    }, signal)
    if (registeredResponse.status !== 200) throw new Error("Registration unavailable")
    return registrationResponse.parse(await registeredResponse.json()).receipt
  }

  async remove(id: string, token: string): Promise<string | null> {
    const response = await this.send("DELETE", "registration", token, { id }, AbortSignal.timeout(4_000))
    if (response.status !== 200) throw new Error("Removal unconfirmed")
    return withdrawalResponse.parse(await response.json()).receipt
  }
}
