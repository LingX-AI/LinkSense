// Thin wrapper over window.linksense.request with dev-only logging.
export async function request<T>(method: string, params: unknown = {}): Promise<T> {
  if (import.meta.env.DEV) console.log(`[rpc →] ${method}`)
  try {
    const result = await window.linksense.request<T>(method, params)
    if (import.meta.env.DEV) console.log(`[rpc ←] ${method}`)
    return result
  } catch (err) {
    if (import.meta.env.DEV) console.log(`[rpc ✕] ${method}`)
    throw err
  }
}
