import type { WorkerRequestTrace } from "./worker-lifecycle.js"

export type WorkerProviderKind = "docker" | "local-process"

export type PosixWorkerProviderCapabilities = {
  isolation: "container" | "none"
  persistentWorkers: boolean
  workspaceIdentity: {
    apiUid: number
    taskUid: number
    sharedGid: number
  }
}
export type WorkerProviderCapabilities = PosixWorkerProviderCapabilities | {
  isolation: "none"
  persistentWorkers: false
  workspaceIdentity: null
}

export type WorkerOwnerPaths = {
  root: string
  owner: string
  home: string
  homeAgentsMountpoint: string
  managed: string
  managedAgents: string
  managedSkills: string
  managedPluginSources: string
  managedPlugins: string
  control: string
  workspaces: string
}

export type WorkerInstanceState = "running" | "stopped" | "failed"

export type WorkerImage = { image: string; revision: string; packageVersion?: string }

export type WorkerInstance = {
  imageRevision?: string
  serviceSessionId?: string
  id: string
  name: string
  endpoint: string
  storageKey: string
  ownerId: string
  state: WorkerInstanceState
}

export type WorkerAcquireInput = {
  serviceSessionId?: string
  ownerId: string
  storageKey: string
  name: string
  probe: boolean
  probeImage?: WorkerImage
  trace?: WorkerRequestTrace
}

/**
 * Owns the placement and lifecycle of a complete LinkSense execution worker.
 * Codex tool and turn semantics stay inside that worker and never leak into a
 * provider implementation.
 */
export interface WorkerProvider {
  readonly kind: WorkerProviderKind
  readonly capabilities: WorkerProviderCapabilities

  configureRuntimeImages?(current: WorkerImage, draining?: WorkerImage): void
  prepareHostDsh?(): Promise<void>
  initialize(): Promise<void>
  discover(): Promise<WorkerInstance[]>
  prepareOwnerFilesystem(paths: WorkerOwnerPaths): Promise<void>
  acquire(input: WorkerAcquireInput): Promise<WorkerInstance>
  resume(worker: WorkerInstance): Promise<WorkerInstance>
  inspect(worker: WorkerInstance, signal?: AbortSignal): Promise<WorkerInstanceState>
  release(worker: WorkerInstance): Promise<void>
  hasWorkerForEnvironment(ownerId: string, serviceSessionId?: string): Promise<boolean>
  healthDetails(
    checkedAt: string,
    options?: { includeResourceUsage?: boolean },
  ): Promise<Record<string, unknown>>
  shutdown(): Promise<void>
}
