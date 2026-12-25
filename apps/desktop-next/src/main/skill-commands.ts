import { mkdtemp, rm } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { AgentId } from '../shared/local-agents.ts'
import type { CapabilityPaths } from './desktop-paths.ts'
import { agentSkillFolders, enabledLinkedSkillFolders } from './local-skills.ts'

/** List enabled linked and project skills for the slash menu without starting an agent session. */
export async function listWorkspaceSkillCommands(
  paths: CapabilityPaths,
  agent: AgentId | null,
  workspace: string | null,
  bashPath?: string,
): Promise<{ name: string; description: string }[]> {
  const folders = agent ? await agentSkillFolders(paths, agent) : await enabledLinkedSkillFolders(paths.dataDir)
  const project = workspace && isAbsolute(workspace) ? workspace : null
  if (!folders.length && !project) return []
  const scratch = await mkdtemp(join(tmpdir(), 'linksense-skill-menu-'))
  try {
    const { readLinkedHarnessSkills, readProjectHarnessSkills } = await import('@linksense/ai-adapter/desktop-skills')
    const environment = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined))
    const base = { environment, ...(bashPath ? { bashPath } : {}), includeReferenceFiles: false }
    const results = await Promise.allSettled([
      project
        ? readProjectHarnessSkills({ ...base, workspace: project, signal: new AbortController().signal })
        : Promise.resolve([]),
      folders.length
        ? readLinkedHarnessSkills({ ...base, folders, runtimeHome: scratch, signal: new AbortController().signal })
        : Promise.resolve([]),
    ])
    const skills = results.flatMap(result => result.status === 'fulfilled' ? result.value : [])
    return [...new Map(skills.map(skill => [skill.name, {
      name: '$' + skill.name,
      description: skill.description,
    }])).values()]
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch(() => undefined)
  }
}
