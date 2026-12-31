export class LinkSenseHttpError extends Error {
  readonly status: number

  constructor(status: number, message: string) {
    super(message)
    this.name = 'LinkSenseHttpError'
    this.status = status
  }
}

export async function readJson(response: Response): Promise<unknown> {
  const text = await response.text()
  if (!text) throw new Error('LinkSense returned an empty response')
  try {
    return JSON.parse(text)
  } catch {
    throw new Error('LinkSense returned invalid JSON')
  }
}

/** Accepts a JSON success body or an empty 204 and surfaces the server message. */
export async function ensureOk(response: Response): Promise<unknown> {
  if (response.status === 204) {
    if (response.ok) return null
    throw new LinkSenseHttpError(
      response.status,
      `LinkSense request failed (HTTP ${response.status})`,
    )
  }
  const body = await readJson(response)
  if (response.ok) return body
  const record =
    body && typeof body === 'object' ? (body as Record<string, unknown>) : {}
  const message =
    typeof record.message === 'string' && record.message
      ? record.message
      : `LinkSense request failed (HTTP ${response.status})`
  throw new LinkSenseHttpError(response.status, message)
}
