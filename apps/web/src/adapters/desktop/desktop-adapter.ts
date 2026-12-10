import { fetch as nativeFetch } from "@mygo-plugins/fetch"
import { isMyGo } from "mygo-runtime"
import { z } from "zod"

import {
  getLoginSessionBoundary,
  isLoginSessionCurrent,
  type LoginSessionBoundary,
} from "@/api/session"

import { Desktop, events } from "./mygo"

const hostInfoSchema = z.strictObject({
  bridgeVersion: z.literal(1),
  serverUrl: z.url(),
  instanceName: z.string().min(1).optional(),
  platform: z.enum(["darwin", "windows"]),
  version: z.string().min(1),
  desktopWorkbench: z.boolean().optional(),
  canChangeServer: z.boolean().optional(),
})

const desktopUpdateStates = [
  "idle",
  "checking",
  "available",
  "current",
  "unavailable",
  "failed",
  "busy",
  "downloading",
  "staged",
  "install_failed",
] as const

export const desktopUpdateChannelSchema = z.enum(["stable", "beta"])
export const desktopUpdateRevisionSchema = z.number().int().nonnegative()
export const desktopUpdateSettingsHref =
  "/settings/desktop#desktop-update-heading"

export type DesktopUpdateState = (typeof desktopUpdateStates)[number]
export type DesktopUpdateChannel = z.infer<typeof desktopUpdateChannelSchema>

const MAX_DESKTOP_UPDATE_NOTES_BYTES = 4_096

const desktopUpdateNotesSchema = z
  .string()
  .refine(
    (notes) =>
      new TextEncoder().encode(notes).length <= MAX_DESKTOP_UPDATE_NOTES_BYTES,
    { message: "DESKTOP_UPDATE_NOTES_TOO_LONG" }
  )

const desktopUpdateResultSchema = z
  .strictObject({
    state: z.enum(desktopUpdateStates),
    version: z.string().min(1).max(80).optional(),
    notes: desktopUpdateNotesSchema.optional(),
    channel: desktopUpdateChannelSchema.optional(),
    betaAvailable: z.boolean().optional(),
    installAvailable: z.boolean().optional(),
    downloadAvailable: z.boolean().optional(),
    downloaded: z.number().int().nonnegative().optional(),
    total: z.number().int().nonnegative().optional(),
    revision: desktopUpdateRevisionSchema.optional(),
  })
  .superRefine((result, context) => {
    if (result.state === "available" && result.version === undefined) {
      context.addIssue({
        code: "custom",
        message: "DESKTOP_UPDATE_VERSION_REQUIRED",
        path: ["version"],
      })
    }
  })

export type DesktopUpdateResult = z.infer<typeof desktopUpdateResultSchema>
export type DesktopNotificationResult =
  "shown" | "denied" | "unsupported" | "cancelled" | "stale" | "failed"

let hostInfo: z.infer<typeof hostInfoSchema> | null = null
let desktopNotificationsSupported = false
let updateRequired = false
const updateListeners = new Set<() => void>()
const navigationListeners = new Set<(path: string) => void>()
let pendingNavigation: string | null = null
let navigationBridgeInstalled = false

function acceptDesktopNavigation(value: unknown): string | null {
  return typeof value === "string" &&
    value.length <= 2_000 &&
    value.startsWith("/") &&
    !value.startsWith("//")
    ? value
    : null
}

export async function initializeDesktopHost(): Promise<null> {
  if (!isMyGo()) return null
  const nativePlatform = window.mygo?.platform
  if (nativePlatform) {
    document.documentElement.dataset.desktopPlatform =
      nativePlatform === "darwin" ? "darwin" : "windows"
  }
  hostInfo = hostInfoSchema.parse(await Desktop.info())
  document.documentElement.dataset.desktopPlatform = hostInfo.platform
  if (!navigationBridgeInstalled) {
    navigationBridgeInstalled = true
    events.desktopNavigate.on((value) => {
      const path = acceptDesktopNavigation(value)
      if (!path) return
      if (navigationListeners.size === 0) {
        pendingNavigation = path
        return
      }
      for (const listener of navigationListeners) listener(path)
    })
  }
  try {
    desktopNotificationsSupported =
      (await Desktop.notificationsSupported()) === true
  } catch {
    desktopNotificationsSupported = false
  }
  return null
}

export function isDesktopHost(): boolean {
  return isMyGo()
}

export function isMacDesktopHost(): boolean {
  return isDesktopHost() && hostInfo?.platform === "darwin"
}

export function isWindowsDesktopHost(): boolean {
  return isDesktopHost() && hostInfo?.platform === "windows"
}

export function supportsDesktopWorkbench(): boolean {
  return isDesktopHost() && hostInfo?.desktopWorkbench === true
}

export function getDesktopServerUrl(): string | null {
  if (!isDesktopHost()) return null
  if (!hostInfo) throw new Error("DESKTOP_HOST_NOT_READY")
  return hostInfo.serverUrl
}

export function getDesktopInstanceName(): string | null {
  if (!isDesktopHost()) return null
  if (!hostInfo) throw new Error("DESKTOP_HOST_NOT_READY")
  return hostInfo.instanceName ?? null
}

export function canChangeDesktopServer(): boolean {
  return isDesktopHost() && hostInfo?.canChangeServer === true
}

export async function changeDesktopServer(): Promise<void> {
  if (!isDesktopHost()) throw new Error("DESKTOP_HOST_UNAVAILABLE")
  await Desktop.changeServer()
}

export async function clearDesktopSession(): Promise<void> {
  if (isDesktopHost()) await Desktop.clearSession()
}

export function hostFetch(
  input: RequestInfo | URL,
  init?: RequestInit
): Promise<Response> {
  return isDesktopHost() ? nativeFetch(input, init) : fetch(input, init)
}

export async function openDesktopExternal(url: string): Promise<void> {
  if (!isDesktopHost()) throw new Error("DESKTOP_HOST_UNAVAILABLE")
  await Desktop.openExternal(url)
}

export function subscribeDesktopNavigation(
  listener: (path: string) => void
): () => void {
  if (!isDesktopHost()) return () => undefined
  navigationListeners.add(listener)
  if (pendingNavigation) {
    const path = pendingNavigation
    pendingNavigation = null
    queueMicrotask(() => {
      if (navigationListeners.has(listener)) listener(path)
    })
  }
  return () => {
    navigationListeners.delete(listener)
  }
}

export function requireDesktopUpdate(): void {
  if (updateRequired) return
  updateRequired = true
  for (const listener of updateListeners) listener()
}

export function getDesktopUpdateRequired(): boolean {
  return isDesktopHost() && updateRequired
}

export function subscribeDesktopUpdate(listener: () => void): () => void {
  updateListeners.add(listener)
  return () => updateListeners.delete(listener)
}

export type LocalArtifactEditorState = "clean" | "dirty" | "saving"

let artifactEditorUpdate: {
  login: LoginSessionBoundary
  pending: Promise<void>
} | undefined

export function setArtifactEditorState(
  state: LocalArtifactEditorState | "editing",
  login = getLoginSessionBoundary()
): Promise<void> {
  if (!isLoginSessionCurrent(login))
    return Promise.reject(new Error("DESKTOP_LOGIN_CHANGED"))
  // MyGo can dispatch concurrent bindings out of order.
  const pending = (artifactEditorUpdate?.pending ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => {
      if (!isLoginSessionCurrent(login)) throw new Error("DESKTOP_LOGIN_CHANGED")
      return Desktop.setLocalCodexArtifactEditorState(state).then(() => {
        if (!isLoginSessionCurrent(login)) throw new Error("DESKTOP_LOGIN_CHANGED")
      })
    })
  artifactEditorUpdate = { login, pending }
  return pending
}

export async function reloadDesktopPage(): Promise<void> {
  if (!isDesktopHost()) throw new Error("DESKTOP_HOST_UNAVAILABLE")
  const login = getLoginSessionBoundary()
  while (artifactEditorUpdate?.login === login) {
    const current = artifactEditorUpdate
    try {
      await current.pending
    } catch (error) {
      if (current === artifactEditorUpdate) throw error
    }
    if (!isLoginSessionCurrent(login)) throw new Error("DESKTOP_LOGIN_CHANGED")
    if (current === artifactEditorUpdate) break
  }
  await Desktop.reloadPage()
}

export async function checkDesktopUpdate(): Promise<DesktopUpdateResult> {
  if (!isDesktopHost()) throw new Error("DESKTOP_HOST_UNAVAILABLE")
  return desktopUpdateResultSchema.parse(await Desktop.checkForUpdate())
}

export async function getDesktopUpdateState(): Promise<DesktopUpdateResult> {
  if (!isMacDesktopHost()) throw new Error("DESKTOP_HOST_UNAVAILABLE")
  return desktopUpdateResultSchema.parse(await Desktop.getUpdateState())
}

export async function installDesktopUpdate(
  revision: number
): Promise<DesktopUpdateResult> {
  if (!isMacDesktopHost()) throw new Error("DESKTOP_HOST_UNAVAILABLE")
  return desktopUpdateResultSchema.parse(
    await Desktop.installUpdate(desktopUpdateRevisionSchema.parse(revision))
  )
}

export async function setDesktopUpdateChannel(
  channel: DesktopUpdateChannel
): Promise<DesktopUpdateResult> {
  if (!isMacDesktopHost()) throw new Error("DESKTOP_HOST_UNAVAILABLE")
  return desktopUpdateResultSchema.parse(
    await Desktop.setUpdateChannel(desktopUpdateChannelSchema.parse(channel))
  )
}

export async function restartDesktopAfterUpdate(): Promise<void> {
  if (!isMacDesktopHost()) throw new Error("DESKTOP_HOST_UNAVAILABLE")
  await Desktop.restartAfterUpdate()
}

export async function openDesktopUpdateInstaller(): Promise<void> {
  if (!isMacDesktopHost()) throw new Error("DESKTOP_HOST_UNAVAILABLE")
  await Desktop.openUpdateInstaller()
}

export function subscribeDesktopUpdateChanged(
  listener: (result: DesktopUpdateResult) => void
): () => void {
  if (!isMacDesktopHost()) return () => undefined
  return events.desktopUpdateChanged.on((value) => {
    const parsed = desktopUpdateResultSchema.safeParse(value)
    if (parsed.success) listener(parsed.data)
  })
}

export async function showDesktopUpdateNotification(
  revision: number,
  signal: AbortSignal
): Promise<DesktopNotificationResult> {
  if (!desktopNotificationsSupported) return "unsupported"
  const parsed = desktopUpdateRevisionSchema
    .refine((value) => value > 0)
    .safeParse(revision)
  if (!parsed.success) return "failed"
  try {
    signal.throwIfAborted()
    await Desktop.showUpdateNotification.with({ signal })(parsed.data)
    return signal.aborted ? "cancelled" : "shown"
  } catch (error) {
    if (signal.aborted) return "cancelled"
    const message = error instanceof Error ? error.message : ""
    if (
      message === "DESKTOP_NOTIFICATIONS_UNSUPPORTED" ||
      message === "method Desktop.ShowUpdateNotification is not bound"
    ) {
      return "unsupported"
    }
    if (message === "DESKTOP_NOTIFICATIONS_DENIED") return "denied"
    if (
      message === "DESKTOP_UPDATE_STALE" ||
      message === "DESKTOP_UPDATE_BUSY" ||
      message === "AUTH_REQUIRED"
    ) {
      return "stale"
    }
    return "failed"
  }
}
