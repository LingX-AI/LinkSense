import {
  fetch as undiciFetch,
  FormData as UndiciFormData,
  type Dispatcher,
} from "undici"

type UndiciRequestInit = NonNullable<Parameters<typeof undiciFetch>[1]>

/**
 * Node's global fetch and the undici package use separate Request/Response
 * type definitions. Keep that boundary here so callers can use the package's
 * dispatcher without mixing the two fetch implementations at runtime.
 */
export function fetchWithUndici(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit & { dispatcher?: Dispatcher },
): Promise<Response> {
  let options = init as UndiciRequestInit | undefined
  // Undici treats Node's global FormData as plain text. Append each entry
  // in order so repeated file fields and their filenames survive encoding.
  if (init?.body instanceof FormData) {
    const body = new UndiciFormData()
    for (const [name, value] of init.body) body.append(name, value)
    options = { ...options, body }
  }
  return undiciFetch(
    input as Parameters<typeof undiciFetch>[0],
    options,
  ) as unknown as Promise<Response>
}
