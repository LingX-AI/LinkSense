import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

type EventListener = (value: unknown) => void

const native = vi.hoisted(() => ({
  mygo: false,
  navigationListeners: new Set<EventListener>(),
  updateListeners: new Set<EventListener>(),
  info: vi.fn(),
  notificationsSupported: vi.fn(),
  changeServer: vi.fn(),
  clearSession: vi.fn(),
  openExternal: vi.fn(),
  checkForUpdate: vi.fn(),
  getUpdateState: vi.fn(),
  installUpdate: vi.fn(),
  setUpdateChannel: vi.fn(),
  restartAfterUpdate: vi.fn(),
  openUpdateInstaller: vi.fn(),
  showUpdateNotification: vi.fn(),
  fetch: vi.fn(),
}))

vi.mock("mygo-runtime", () => ({
  isMyGo: () => native.mygo,
}))

vi.mock("@mygo-plugins/fetch", () => ({
  fetch: native.fetch,
}))

vi.mock("./mygo", () => ({
  Desktop: {
    info: native.info,
    notificationsSupported: native.notificationsSupported,
    changeServer: native.changeServer,
    clearSession: native.clearSession,
    openExternal: native.openExternal,
    checkForUpdate: native.checkForUpdate,
    getUpdateState: native.getUpdateState,
    installUpdate: native.installUpdate,
    setUpdateChannel: native.setUpdateChannel,
    restartAfterUpdate: native.restartAfterUpdate,
    openUpdateInstaller: native.openUpdateInstaller,
    showUpdateNotification: {
      with:
        ({ signal }: { signal: AbortSignal }) =>
        (revision: number) =>
          native.showUpdateNotification(revision, signal),
    },
  },
  events: {
    desktopNavigate: {
      on: (listener: EventListener) => {
        native.navigationListeners.add(listener)
        return () => native.navigationListeners.delete(listener)
      },
    },
    desktopUpdateChanged: {
      on: (listener: EventListener) => {
        native.updateListeners.add(listener)
        return () => native.updateListeners.delete(listener)
      },
    },
  },
}))

const defaultHostInfo = {
  bridgeVersion: 1,
  serverUrl: "https://linksense.example",
  instanceName: "LinkSense Example",
  platform: "darwin",
  version: "0.3.15",
  desktopWorkbench: true,
  canChangeServer: true,
}

async function loadAdapter() {
  return import("./desktop-adapter")
}

function emitNavigation(value: unknown) {
  for (const listener of native.navigationListeners) listener(value)
}

function emitUpdate(value: unknown) {
  for (const listener of native.updateListeners) listener(value)
}

describe("desktop adapter", () => {
  beforeEach(() => {
    vi.resetModules()
    native.mygo = false
    native.navigationListeners.clear()
    native.updateListeners.clear()
    for (const mock of [
      native.info,
      native.notificationsSupported,
      native.changeServer,
      native.clearSession,
      native.openExternal,
      native.checkForUpdate,
      native.getUpdateState,
      native.installUpdate,
      native.setUpdateChannel,
      native.restartAfterUpdate,
      native.openUpdateInstaller,
      native.showUpdateNotification,
      native.fetch,
    ]) {
      mock.mockReset()
    }
    native.info.mockResolvedValue(defaultHostInfo)
    native.notificationsSupported.mockResolvedValue(false)
    native.changeServer.mockResolvedValue(undefined)
    native.clearSession.mockResolvedValue(undefined)
    native.openExternal.mockResolvedValue(undefined)
    native.restartAfterUpdate.mockResolvedValue(undefined)
    native.openUpdateInstaller.mockResolvedValue(undefined)
    native.showUpdateNotification.mockResolvedValue(undefined)
    delete document.documentElement.dataset.desktopPlatform
    Object.defineProperty(window, "mygo", {
      configurable: true,
      value: undefined,
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("uses browser behavior when the native host is absent", async () => {
    const browserFetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal("fetch", browserFetch)
    const adapter = await loadAdapter()

    await expect(adapter.initializeDesktopHost()).resolves.toBeNull()
    expect(adapter.isDesktopHost()).toBe(false)
    expect(adapter.supportsDesktopWorkbench()).toBe(false)
    expect(adapter.getDesktopServerUrl()).toBeNull()
    expect(adapter.getDesktopInstanceName()).toBeNull()
    expect(adapter.canChangeDesktopServer()).toBe(false)

    await adapter.hostFetch("/api/v1/system/bootstrap")
    expect(browserFetch).toHaveBeenCalledWith(
      "/api/v1/system/bootstrap",
      undefined
    )
    expect(adapter.subscribeDesktopNavigation(vi.fn())).toEqual(
      expect.any(Function)
    )
    await expect(
      adapter.openDesktopExternal("https://linksense.example")
    ).rejects.toThrow("DESKTOP_HOST_UNAVAILABLE")
  })

  it("initializes the local workbench and exposes only trusted host metadata", async () => {
    native.mygo = true
    native.info.mockResolvedValue({
      ...defaultHostInfo,
      platform: "windows",
    })
    native.notificationsSupported.mockResolvedValue(true)
    Object.defineProperty(window, "mygo", {
      configurable: true,
      value: { platform: "windows" },
    })
    const adapter = await loadAdapter()

    await adapter.initializeDesktopHost()

    expect(document.documentElement.dataset.desktopPlatform).toBe("windows")
    expect(adapter.isDesktopHost()).toBe(true)
    expect(adapter.isMacDesktopHost()).toBe(false)
    expect(adapter.isWindowsDesktopHost()).toBe(true)
    expect(adapter.supportsDesktopWorkbench()).toBe(true)
    expect(adapter.getDesktopServerUrl()).toBe("https://linksense.example")
    expect(adapter.getDesktopInstanceName()).toBe("LinkSense Example")
    expect(adapter.canChangeDesktopServer()).toBe(true)

    await adapter.changeDesktopServer()
    await adapter.clearDesktopSession()
    await adapter.openDesktopExternal("https://linksense.example/settings")
    expect(native.changeServer).toHaveBeenCalledOnce()
    expect(native.clearSession).toHaveBeenCalledOnce()
    expect(native.openExternal).toHaveBeenCalledWith(
      "https://linksense.example/settings"
    )
  })

  it("queues one safe launch route and rejects unsafe native navigation", async () => {
    native.mygo = true
    const adapter = await loadAdapter()
    await adapter.initializeDesktopHost()

    emitNavigation("//evil.example/path")
    emitNavigation("https://evil.example/path")
    emitNavigation(`/${"a".repeat(2_000)}`)
    emitNavigation("/desktop/local/thread-1")

    const navigate = vi.fn()
    const unsubscribe = adapter.subscribeDesktopNavigation(navigate)
    await Promise.resolve()
    expect(navigate).toHaveBeenCalledExactlyOnceWith("/desktop/local/thread-1")

    emitNavigation("/settings/desktop")
    expect(navigate).toHaveBeenLastCalledWith("/settings/desktop")
    unsubscribe()
    emitNavigation("/desktop/local/thread-2")
    expect(navigate).toHaveBeenCalledTimes(2)
  })

  it("validates update results and bounds release notes by UTF-8 bytes", async () => {
    native.mygo = true
    native.checkForUpdate.mockResolvedValue({
      state: "available",
      version: "0.4.0",
      notes: "你".repeat(1_365),
      revision: 7,
    })
    native.getUpdateState.mockResolvedValue({ state: "current" })
    native.installUpdate.mockResolvedValue({
      state: "downloading",
      downloaded: 10,
      total: 100,
    })
    native.setUpdateChannel.mockResolvedValue({
      state: "idle",
      channel: "beta",
    })
    const adapter = await loadAdapter()
    await adapter.initializeDesktopHost()

    await expect(adapter.checkDesktopUpdate()).resolves.toMatchObject({
      state: "available",
      version: "0.4.0",
      revision: 7,
    })
    await expect(adapter.getDesktopUpdateState()).resolves.toEqual({
      state: "current",
    })
    await expect(adapter.installDesktopUpdate(7)).resolves.toMatchObject({
      state: "downloading",
    })
    await expect(adapter.setDesktopUpdateChannel("beta")).resolves.toEqual({
      state: "idle",
      channel: "beta",
    })

    native.checkForUpdate.mockResolvedValueOnce({
      state: "available",
      version: "0.4.0",
      notes: "你".repeat(1_366),
    })
    await expect(adapter.checkDesktopUpdate()).rejects.toThrow(
      "DESKTOP_UPDATE_NOTES_TOO_LONG"
    )
    native.checkForUpdate.mockResolvedValueOnce({ state: "available" })
    await expect(adapter.checkDesktopUpdate()).rejects.toThrow(
      "DESKTOP_UPDATE_VERSION_REQUIRED"
    )
  })

  it("delivers only valid update events and update-required transitions", async () => {
    native.mygo = true
    const adapter = await loadAdapter()
    await adapter.initializeDesktopHost()
    const onNativeUpdate = vi.fn()
    const stopNativeUpdate =
      adapter.subscribeDesktopUpdateChanged(onNativeUpdate)
    const onRequired = vi.fn()
    const stopRequired = adapter.subscribeDesktopUpdate(onRequired)

    emitUpdate({ state: "available" })
    emitUpdate({ state: "available", version: "0.4.0", revision: 9 })
    expect(onNativeUpdate).toHaveBeenCalledExactlyOnceWith({
      state: "available",
      version: "0.4.0",
      revision: 9,
    })

    adapter.requireDesktopUpdate()
    adapter.requireDesktopUpdate()
    expect(adapter.getDesktopUpdateRequired()).toBe(true)
    expect(onRequired).toHaveBeenCalledOnce()

    stopNativeUpdate()
    stopRequired()
  })

  it("maps native update notification outcomes without exposing native errors", async () => {
    native.mygo = true
    native.notificationsSupported.mockResolvedValue(true)
    const adapter = await loadAdapter()
    await adapter.initializeDesktopHost()

    await expect(
      adapter.showDesktopUpdateNotification(1, new AbortController().signal)
    ).resolves.toBe("shown")
    await expect(
      adapter.showDesktopUpdateNotification(0, new AbortController().signal)
    ).resolves.toBe("failed")
    await expect(
      adapter.showDesktopUpdateNotification(2, AbortSignal.abort())
    ).resolves.toBe("cancelled")

    native.showUpdateNotification.mockRejectedValueOnce(
      new Error("DESKTOP_NOTIFICATIONS_DENIED")
    )
    await expect(
      adapter.showDesktopUpdateNotification(3, new AbortController().signal)
    ).resolves.toBe("denied")

    native.showUpdateNotification.mockRejectedValueOnce(
      new Error("DESKTOP_UPDATE_STALE")
    )
    await expect(
      adapter.showDesktopUpdateNotification(4, new AbortController().signal)
    ).resolves.toBe("stale")

    native.showUpdateNotification.mockRejectedValueOnce(
      new Error("method Desktop.ShowUpdateNotification is not bound")
    )
    await expect(
      adapter.showDesktopUpdateNotification(5, new AbortController().signal)
    ).resolves.toBe("unsupported")
  })
})
