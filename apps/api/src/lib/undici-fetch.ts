import {
  fetch as undiciFetch,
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
  return undiciFetch(
    input as Parameters<typeof undiciFetch>[0],
    init as UndiciRequestInit,
  ) as unknown as Promise<Response>
}
