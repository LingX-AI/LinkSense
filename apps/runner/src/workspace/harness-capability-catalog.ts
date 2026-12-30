import { constants } from "node:fs"
import { open, readdir, realpath } from "node:fs/promises"
import path from "node:path"

import { builtInCapabilityId, capabilityPackageNameSchema, officialConnectionPluginFor } from "@linksense/shared"
import { allowsImplicitSkillInvocation, parseSkillManifest } from "@linksense/shared/skill-manifest"
import { z } from "zod"

import {
  CapabilityRuntimeError,
  type CapabilityRuntimeInput,
  type CapabilityRuntimeManager,
} from "./capability-runtime.js"
import { resolveChildPath } from "./filesystem.js"

type SkillSource = { root: string; pluginRoot?: string; mcpFile?: string }

export type HarnessCapabilityCatalog = {
  skills: Array<{ name: string; description: string; capabilityId: string }>
  servers: Array<{ name: string; capabilityId: string; root: string; server: unknown }>
  readSkill(name: string, relativePath?: string): Promise<string>
  release(): Promise<void>
}

const serversSchema = z.record(z.string().max(160).refine(name => name.trim() !== ""), z.record(z.string(), z.unknown()))
  .refine(servers => Object.keys(servers).length > 0 && Object.keys(servers).length <= 128)
const declaration = z.string().startsWith("./")
const pluginSchema = z.object({
  name: capabilityPackageNameSchema,
  skills: declaration.optional(),
  mcpServers: z.union([declaration, serversSchema]).optional(),
})

// The only intentional links are HOME/.agents and its current publication.
// Both have already been resolved under the publication lock.
async function readText(file: string, limit: number | "frontmatter" = 1_000_000): Promise<string> {
  if (await realpath(file) !== file) throw new CapabilityRuntimeError()
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || stat.nlink !== 1) throw new CapabilityRuntimeError()
    if (limit === "frontmatter") {
      // Enough for the shared parser's 32k characters including multibyte text.
      const prefix = Buffer.alloc(Math.min(stat.size, 128 * 1024))
      const { bytesRead } = await handle.read(prefix)
      return prefix.toString("utf8", 0, bytesRead)
    }
    if (stat.size > limit) throw new CapabilityRuntimeError()
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await handle.readFile())
    if (text.includes("\0")) throw new CapabilityRuntimeError()
    return text
  } finally {
    await handle.close()
  }
}

function missing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT"
}

async function automatic(root: string): Promise<boolean> {
  try {
    return allowsImplicitSkillInvocation(await readText(path.join(root, "agents/openai.yaml"), 32_000))
  } catch (error) {
    // Installed plugins may contain unvalidated optional policy files. Only
    // an absent file permits implicit use. Invalid policies affect this Skill alone.
    return missing(error)
  }
}

async function readResource(source: SkillSource, relativePath: string): Promise<string> {
  const resource = relativePath.replace(/^\.\//u, "")
  if (resource.includes("\\") || resource.includes(":") ||
      resource.split("/").some(segment => !segment || segment.startsWith("."))) throw new CapabilityRuntimeError()
  const read = async (root: string) => {
    const file = resolveChildPath(root, resource)
    if (source.mcpFile && file.toLowerCase() === source.mcpFile.toLowerCase()) throw new CapabilityRuntimeError()
    return readText(file)
  }
  try {
    return await read(source.root)
  } catch (error) {
    // Some installed plugins share scripts between their Skills.
    if (missing(error) && source.pluginRoot && resource.startsWith("scripts/")) return read(source.pluginRoot)
    throw error
  }
}

export async function openHarnessCapabilityCatalog(input: {
  home: string
  controlRoot: string
  capabilityGeneration: string
  capabilities: CapabilityRuntimeInput[]
  manager: CapabilityRuntimeManager
  priorityCapabilityIds?: readonly string[]
  includeBuiltIns?: boolean
}): Promise<HarnessCapabilityCatalog> {
  const { manager, controlRoot, capabilityGeneration: expectedGeneration, capabilities } = input
  const lease = await manager.acquireLease({ controlRoot, expectedGeneration })
  try {
    const runtime = await manager.resolvePublished({
      userHome: input.home, controlRoot, expectedGeneration, capabilities, lockHeld: true, reuseImmutableSnapshot: true,
    })
    // Pin immutable roots before another turn can replace the 'current' link.
    const snapshot = await realpath(path.dirname(runtime.skillsRoot))
    const skillsRoot = path.join(snapshot, path.basename(runtime.skillsRoot))
    const pluginRoot = path.join(snapshot, path.basename(runtime.pluginSourceRoot))
    const skills: HarnessCapabilityCatalog["skills"] = []
    const servers: HarnessCapabilityCatalog["servers"] = []
    const sources = new Map<string, SkillSource>()
    const addSkill = async (source: SkillSource, capabilityId: string, plugin?: string) => {
      const metadata = parseSkillManifest(await readText(path.join(source.root, "SKILL.md"), "frontmatter"))
      if (plugin) capabilityPackageNameSchema.parse(metadata.name)
      else if (metadata.name !== path.basename(source.root)) throw new CapabilityRuntimeError()
      const name = plugin ? `${plugin}:${metadata.name}` : metadata.name
      if (sources.has(name)) throw new CapabilityRuntimeError()
      if (!input.priorityCapabilityIds?.includes(capabilityId) && !await automatic(source.root)) return
      sources.set(name, source)
      skills.push({ name, description: metadata.description || metadata.name, capabilityId })
    }
    const standalone = new Set<string>()
    for (const capability of capabilities) {
      if (capability.type === "skill") {
        standalone.add(capability.name)
        await addSkill({ root: path.join(skillsRoot, capability.name) }, capability.id)
        continue
      }
      // Official packages are part of the verified publication but use the trusted connector launcher.
      if (officialConnectionPluginFor(capability)) continue
      const root = path.join(pluginRoot, capability.name)
      const manifest = pluginSchema.parse(JSON.parse(await readText(path.join(root, ".codex-plugin/plugin.json"))))
      if (manifest.name !== capability.name) throw new CapabilityRuntimeError()
      let configs = manifest.mcpServers
      let mcpFile: string | undefined
      if (typeof configs === "string") {
        mcpFile = resolveChildPath(root, configs)
        configs = z.object({ mcpServers: serversSchema }).parse(JSON.parse(await readText(mcpFile))).mcpServers
      }
      for (const [name, server] of Object.entries(configs ?? {})) {
        servers.push({ name, capabilityId: capability.id, root, server })
      }
      if (manifest.skills) {
        const directory = path.resolve(root, manifest.skills) === root ? root : resolveChildPath(root, manifest.skills)
        if (await realpath(directory) !== directory) throw new CapabilityRuntimeError()
        const paths = await readdir(directory, { recursive: true, withFileTypes: true })
        const entries = paths.filter(file => file.isFile() && file.name === "SKILL.md").map(file => file.parentPath).sort()
        for (const entry of entries) {
          await addSkill({ root: entry, pluginRoot: root, ...(mcpFile ? { mcpFile } : {}) }, capability.id, capability.name)
        }
      }
    }
    if (input.includeBuiltIns !== false) {
      for (const [name, key] of manager.builtInSkillsFor(standalone)) {
        await addSkill({ root: path.join(skillsRoot, name) }, builtInCapabilityId(key))
      }
    }
    return {
      skills,
      servers,
      async readSkill(name, relativePath = "SKILL.md") {
        const source = sources.get(name)
        if (!source) throw new CapabilityRuntimeError()
        try {
          return await readResource(source, relativePath)
        } catch {
          throw new CapabilityRuntimeError()
        }
      },
      async release() { sources.clear() },
    }
  } catch {
    // Parsing and filesystem errors can contain configuration or private paths.
    throw new CapabilityRuntimeError()
  } finally {
    await lease.release()
  }
}
