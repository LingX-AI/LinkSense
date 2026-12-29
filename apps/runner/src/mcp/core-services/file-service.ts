import { constants, type Stats } from "node:fs"
import { lstat, open, realpath, readdir } from "node:fs/promises"
import path from "node:path"

import { harnessImageRequestSchema, harnessImageResultSchema, isWindowsHostDevelopment, linksenseRuntimeIdentity, webBundleLimits, workspacePermissionPolicy } from "@linksense/shared"
import type { Tool } from "@modelcontextprotocol/sdk/types.js"
import { z } from "zod"

import {
  failureToolResult,
  successToolResult,
  withRequestTimeout,
  type CoreMcpModuleDefinition,
  type CoreMcpToolModule,
} from "../core-service-module.js"

const artifactPathSchema = z.string().min(1).max(2_000)
  .refine(value => !path.isAbsolute(value) && !value.includes("\0"))
const artifactArgumentsSchema = z.strictObject({
  workspace_relative_path: artifactPathSchema,
  display_name: z.string().min(1).max(260),
  mime_type: z.string().max(160).optional(),
  artifact_kind: z.string().max(80).optional(),
  web_root_relative_path: artifactPathSchema.optional(),
})

const artifactResultSchema = z.object({
  success: z.literal(true),
  artifact_id: z.uuid(),
  file_id: z.uuid(),
  display_name: z.string().min(1).max(260),
  download_card_event_id: z.uuid(),
})

const artifactFailureSchema = z.object({
  code: z.enum([
    "WEB_SITE_BUNDLE_INVALID",
    "WEB_SITE_RESOURCES_MISSING",
    "ARTIFACT_NOT_FOUND",
    "ARTIFACT_REGISTRATION_BUSY",
    "ARTIFACT_REGISTRATION_FAILED",
    "ARTIFACT_REGISTRATION_INVALID",
    "ARTIFACT_REGISTRATION_UNAVAILABLE",
    "FILE_LIMIT_EXCEEDED",
    "FILE_SERVICE_FORBIDDEN",
    "FILE_SERVICE_TURN_INACTIVE",
    "RUNNER_OPERATION_UNCERTAIN",
  ]),
  retryable: z.boolean(),
  artifact_id: z.uuid().optional(),
})

type ArtifactFailure = z.infer<typeof artifactFailureSchema>

class FileServiceMcpError extends Error {
  constructor(readonly failure: ArtifactFailure) {
    super(failure.code)
    this.name = "FileServiceMcpError"
  }
}

const viewImageTool: Tool = {
  name: "view_image",
  annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false },
  description: "View the actual pixels of a PNG, JPEG or WebP file in this task. Use this for image attachments, screenshots and rendered pages. Supply its path relative to the task workspace. Never infer image content from file metadata.",
  inputSchema: {
    type: "object", properties: { path: { type: "string", minLength: 1, maxLength: 2_000 } },
    required: ["path"], additionalProperties: false,
  },
}
const viewImageInput = z.strictObject({ path: z.string().min(1).max(2_000) })
const imagePath = harnessImageRequestSchema.pick({ workspaceRelativePath: true })

export const fileServiceCoreMcpModule = {
  key: "file_service",
  modes: ["default"],
  toolNames: ["register_artifact", "view_image"],
  create({ environment, workspaceRoot }): CoreMcpToolModule {
    const endpoint = z.url().parse(environment.LINKSENSE_FILE_SERVICE_ENDPOINT)
    const token = z
      .string()
      .min(32)
      .parse(environment.LINKSENSE_FILE_SERVICE_TOKEN)
    z.uuid().parse(environment.LINKSENSE_CONVERSATION_ID)

    return {
      key: "file_service",
      tools: [artifactTool, viewImageTool],
      async callTool(input) {
        if (input.toolName === "view_image") {
          try {
            const { path: source } = viewImageInput.parse(input.argumentsValue)
            const body = imagePath.parse({
              workspaceRelativePath: path.relative(workspaceRoot, path.resolve(workspaceRoot, source)).split(path.sep).join("/"),
            })
            await prepareArtifactForSharedRead(workspaceRoot, body.workspaceRelativePath)
            const response = await fetch(endpoint.replace(/\/register-artifact$/u, "/view-image"), {
              method: "POST",
              headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
              body: JSON.stringify(body),
              signal: withRequestTimeout(input.signal, 30_000),
            })
            if (!response.ok) {
              await response.body?.cancel()
              throw new Error("Image unavailable")
            }
            const image = harnessImageResultSchema.parse(await response.json())
            return { content: [
              { type: "text", text: JSON.stringify({ file_id: image.file_id }) },
              { type: "image", mimeType: image.mimeType, data: image.data },
            ] }
          } catch (error) {
            if (input.signal.aborted) throw error
            return failureToolResult({ code: "IMAGE_PREVIEW_UNAVAILABLE", retryable: false })
          }
        }
        try {
          const arguments_ = artifactArgumentsSchema.parse(
            input.argumentsValue,
          )
          await prepareArtifactForSharedRead(
            workspaceRoot,
            arguments_.workspace_relative_path,
            !!arguments_.web_root_relative_path,
          )
          if (arguments_.web_root_relative_path) await prepareWebDirectory(workspaceRoot, arguments_.web_root_relative_path)
          const response = await fetch(endpoint, {
            method: "POST",
            headers: {
              authorization: `Bearer ${token}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({
              workspaceRelativePath: arguments_.workspace_relative_path,
              displayName: arguments_.display_name,
              ...(arguments_.mime_type
                ? { mimeType: arguments_.mime_type }
                : {}),
              ...(arguments_.artifact_kind
                ? { artifactKind: arguments_.artifact_kind }
                : {}),
              ...(arguments_.web_root_relative_path ? { webRootRelativePath: arguments_.web_root_relative_path } : {}),
            }),
            signal: withRequestTimeout(input.signal, 30_000),
          })
          const result = await parseResponse(response)
          if (!response.ok) {
            const failure = artifactFailureSchema.safeParse(result)
            return failureToolResult(
              failure.success
                ? failure.data
                : {
                    code: "ARTIFACT_REGISTRATION_UNAVAILABLE",
                    retryable: true,
                  },
            )
          }
          const artifact = artifactResultSchema.safeParse(result)
          if (!artifact.success) {
            throw new FileServiceMcpError({
              code: "ARTIFACT_REGISTRATION_UNAVAILABLE",
              retryable: true,
            })
          }
          return successToolResult(artifact.data)
        } catch (error) {
          if (input.signal.aborted) throw error
          return failureToolResult(classifyFailure(error))
        }
      },
    }
  },
} satisfies CoreMcpModuleDefinition

async function prepareArtifactForSharedRead(
  workspaceRootInput: string,
  workspaceRelativePath: string,
  webResource = false,
): Promise<void> {
  const workspaceRoot = path.resolve(workspaceRootInput)
  const target = path.resolve(workspaceRoot, workspaceRelativePath)
  const relativeTarget = path.relative(workspaceRoot, target)
  if (
    !relativeTarget ||
    relativeTarget === ".." ||
    relativeTarget.startsWith(`..${path.sep}`) ||
    path.isAbsolute(relativeTarget)
  ) {
    throw invalidArtifactRegistration()
  }

  let fileInfo
  try {
    fileInfo = await lstat(target)
  } catch (error) {
    if (isNodeError(error, "ENOENT") || isNodeError(error, "ENOTDIR")) {
      throw new FileServiceMcpError({
        code: webResource ? "WEB_SITE_RESOURCES_MISSING" : "ARTIFACT_NOT_FOUND", retryable: false,
      })
    }
    throw invalidArtifactRegistration()
  }
  if (!fileInfo.isFile() || fileInfo.isSymbolicLink() || fileInfo.nlink !== 1) {
    throw invalidArtifactRegistration()
  }
  const [canonicalWorkspace, canonicalTarget] = await Promise.all([
    realpath(workspaceRoot),
    realpath(target),
  ]).catch(() => {
    throw invalidArtifactRegistration()
  })
  if (!canonicalTarget.startsWith(`${canonicalWorkspace}${path.sep}`)) {
    throw invalidArtifactRegistration()
  }

  const directories: Array<{ path: string; info: Stats }> = []
  let directory = path.dirname(target)
  while (directory !== workspaceRoot) {
    const info = await lstat(directory).catch(() => {
      throw invalidArtifactRegistration()
    })
    if (!info.isDirectory() || info.isSymbolicLink()) {
      throw invalidArtifactRegistration()
    }
    directories.push({ path: directory, info })
    const parent = path.dirname(directory)
    if (parent === directory) throw invalidArtifactRegistration()
    directory = parent
  }

  if (isWindowsHostDevelopment()) return
  for (const entry of directories.reverse()) {
    await normalizeSharedEntry(
      entry.path,
      entry.info,
      workspacePermissionPolicy.sharedDirectory,
      0o010,
    )
  }
  const fileMode =
    (fileInfo.mode & 0o111) !== 0
      ? workspacePermissionPolicy.sharedExecutableFile
      : workspacePermissionPolicy.sharedReadableFile
  await normalizeSharedEntry(target, fileInfo, fileMode, 0o040)
}

async function normalizeSharedEntry(
  target: string,
  info: Stats,
  mode: number,
  requiredGroupBit: number,
): Promise<void> {
  const currentUid = process.getuid?.()
  const sharedGid = process.getgid?.()
  if (currentUid === undefined || sharedGid === undefined) {
    throw invalidArtifactRegistration()
  }
  const taskOwned = currentUid === linksenseRuntimeIdentity.apiUid && sharedGid === linksenseRuntimeIdentity.sharedGid &&
    info.uid === linksenseRuntimeIdentity.taskUid && info.gid === sharedGid
  if (info.uid !== currentUid && !taskOwned) {
    if (info.gid !== sharedGid || (info.mode & requiredGroupBit) === 0) throw invalidArtifactRegistration()
    return
  }
  if (info.gid === sharedGid && ((info.mode & 0o7777) === mode ||
      (taskOwned && (info.mode & requiredGroupBit) !== 0))) return

  // The HTTP server may run as supervisor. Bind mode changes to the
  // checked inode, never to a path that the task may have replaced.
  try {
    const handle = await open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK |
      (info.isDirectory() ? constants.O_DIRECTORY : 0))
    try {
      const current = await handle.stat()
      if (current.dev !== info.dev || current.ino !== info.ino || current.uid !== info.uid ||
          current.gid !== info.gid || (current.isFile() && current.nlink !== 1)) throw invalidArtifactRegistration()
      if (info.gid !== sharedGid) await handle.chown(info.uid, sharedGid)
      await handle.chmod(mode)
    } finally {
      await handle.close()
    }
  } catch {
    throw invalidArtifactRegistration()
  }
}

function invalidArtifactRegistration(): FileServiceMcpError {
  return new FileServiceMcpError({
    code: "ARTIFACT_REGISTRATION_INVALID",
    retryable: false,
  })
}

async function parseResponse(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    throw new FileServiceMcpError({
      code: "ARTIFACT_REGISTRATION_UNAVAILABLE",
      retryable: true,
    })
  }
}

function classifyFailure(error: unknown): ArtifactFailure {
  if (error instanceof FileServiceMcpError) return error.failure
  if (error instanceof z.ZodError) {
    return {
      code: "ARTIFACT_REGISTRATION_INVALID",
      retryable: false,
    }
  }
  return {
    code: "ARTIFACT_REGISTRATION_UNAVAILABLE",
    retryable: true,
  }
}

function isNodeError(
  error: unknown,
  code: string,
): error is NodeJS.ErrnoException {
  return error instanceof Error && "code" in error && error.code === code
}

const artifactTool = {
  name: "register_artifact",
  description:
    "Register an existing file from the current task as a downloadable artifact. To deliver a registered file, include a Markdown link in the final answer using the returned display_name as its relative target, for example [report.pdf](report.pdf). Link only final deliverables there; keep process images, temporary outputs, and reference files in commentary. For a webpage with local JS, CSS, images, fonts, or data, put all public files in a dedicated directory and set web_root_relative_path to that directory; workspace_relative_path is its HTML entry. This snapshots the complete website for link sharing. Use relative resource URLs, including runtime fetch URLs. Do not include secrets, dotfiles, node_modules, source maps, or source projects; use their built static output. Single self-contained HTML needs no web_root_relative_path.",
  inputSchema: {
    type: "object",
    properties: {
      workspace_relative_path: { type: "string" },
      display_name: { type: "string" },
      mime_type: { type: "string" },
      artifact_kind: { type: "string" },
      web_root_relative_path: { type: "string", description: "Dedicated public website directory inside this task workspace; never the whole workspace." },
    },
    required: ["workspace_relative_path", "display_name"],
    additionalProperties: false,
  },
} satisfies Tool

async function prepareWebDirectory(workspaceRootInput: string, directory: string): Promise<void> {
  const workspaceRoot = await realpath(workspaceRootInput)
  const root = path.resolve(workspaceRoot, directory)
  if (!root.startsWith(`${workspaceRoot}${path.sep}`)) throw invalidArtifactRegistration()
  let entries = 0
  const visit = async (current: string, depth: number): Promise<void> => {
    if (depth > webBundleLimits.depth) throw invalidArtifactRegistration()
    const info = await lstat(current)
    if (!info.isDirectory() || info.isSymbolicLink() || await realpath(current) !== current) throw invalidArtifactRegistration()
    for (const name of await readdir(current)) {
      if (++entries > webBundleLimits.entries || name.startsWith(".") || name === "node_modules") throw invalidArtifactRegistration()
      const target = path.join(current, name)
      const stat = await lstat(target)
      if (stat.isSymbolicLink()) throw invalidArtifactRegistration()
      if (stat.isDirectory()) await visit(target, depth + 1)
      else await prepareArtifactForSharedRead(workspaceRoot, path.relative(workspaceRoot, target), true)
    }
  }
  try {
    await visit(root, 0)
  } catch (error) {
    if (error instanceof FileServiceMcpError) throw error
    if (isNodeError(error, "ENOENT") || isNodeError(error, "ENOTDIR")) {
      throw new FileServiceMcpError({ code: "WEB_SITE_RESOURCES_MISSING", retryable: false })
    }
    if (isNodeError(error, "EACCES") || isNodeError(error, "EPERM")) throw invalidArtifactRegistration()
    throw error
  }
}
