import { afterEach, expect, it, vi } from "vitest"
import { browserExtensionRequest } from "./bridge"

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it("reports no extension when no window is available", async () => {
  vi.stubGlobal("window", undefined)

  await expect(browserExtensionRequest("detect")).resolves.toEqual({
    detected: false,
  })
})

it("ignores spoofed messages from other origins and accepts only the matching request", async () => {
  vi.useFakeTimers()
  const send = vi.spyOn(window, "postMessage")
  const response = browserExtensionRequest("detect")
  const outgoing = send.mock.calls[0]?.[0] as { id: string }
  const data = {
    source: "linksense-extension",
    id: outgoing.id,
    result: { detected: true },
  }
  window.dispatchEvent(
    new MessageEvent("message", {
      source: window,
      origin: "https://untrusted.test",
      data,
    })
  )
  window.dispatchEvent(
    new MessageEvent("message", {
      source: window,
      origin: location.origin,
      data: { ...data, id: "wrong" },
    })
  )
  window.dispatchEvent(
    new MessageEvent("message", {
      source: window,
      origin: location.origin,
      data,
    })
  )
  await expect(response).resolves.toEqual({ detected: true })
})

it("settles an unanswered request when the browser global has been removed", async () => {
  vi.useFakeTimers()
  vi.spyOn(window, "postMessage").mockImplementation(() => {})
  const remove = vi.spyOn(window, "removeEventListener")
  const globals = ["window", "removeEventListener"] as const
  const descriptors = Object.getOwnPropertyDescriptors(globalThis)
  const response = browserExtensionRequest("detect")

  try {
    for (const name of globals)
      expect(Reflect.deleteProperty(globalThis, name)).toBe(true)
    vi.advanceTimersByTime(1_500)
  } finally {
    for (const name of globals)
      Object.defineProperty(globalThis, name, descriptors[name])
  }

  await expect(response).resolves.toEqual({ detected: false })
  expect(remove).toHaveBeenCalledExactlyOnceWith("message", expect.any(Function))
})

it("cancels its message listener and timer when the caller aborts", async () => {
  vi.useFakeTimers()
  const send = vi.spyOn(window, "postMessage")
  const remove = vi.spyOn(window, "removeEventListener")
  const clear = vi.spyOn(globalThis, "clearTimeout")
  const controller = new AbortController()
  const response = browserExtensionRequest("detect", undefined, {
    owner_id: "user-1",
    signal: controller.signal,
  })

  controller.abort()

  await expect(response).resolves.toEqual({ detected: false })
  expect(remove).toHaveBeenCalledWith("message", expect.any(Function))
  expect(clear).toHaveBeenCalledOnce()
  expect(send.mock.calls[0]?.[0]).not.toHaveProperty("signal")
  send.mockRestore()
  remove.mockRestore()
  clear.mockRestore()
})

it("uses the listener cleanup captured when the request starts", async () => {
  vi.useFakeTimers()
  const send = vi.spyOn(window, "postMessage")
  const originalRemove = window.removeEventListener
  const response = browserExtensionRequest("detect")

  Object.defineProperty(window, "removeEventListener", {
    configurable: true,
    value: undefined,
  })
  try {
    vi.advanceTimersByTime(1500)
    await expect(response).resolves.toEqual({ detected: false })
  } finally {
    Object.defineProperty(window, "removeEventListener", {
      configurable: true,
      value: originalRemove,
    })
    send.mockRestore()
  }
})
