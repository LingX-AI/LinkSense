import { isAbsolute } from 'node:path'
import type { AgentId } from '../shared/local-agents.ts'
import type { CapabilityPaths } from './desktop-paths.ts'
import { agentSkillFolders, enabledLinkedSkillFolders } from './local-skills.ts'

/** List enabled linked and project skills for the slash menu without starting an agent session. */
export async function listWorkspaceSkillCommands(
  paths: CapabilityPaths,
  agent: AgentId | null,
  workspace: string | null,
): Promise<{ name: string; description: string }[]> {
  const skills = await loadWorkspaceSkills(paths, agent, workspace, { includeReferenceFiles: false })
  return skills.map(({ name, description }) => ({ name: '$' + name, description }))
}

export async function loadWorkspaceSkills(
  paths: CapabilityPaths | Pick<CapabilityPaths, 'dataDir'>,
  agent: AgentId | null,
  workspace: string | null,
  options: { includeReferenceFiles: boolean; signal?: AbortSignal },
) {
  const folders = agent && 'home' in paths
    ? await agentSkillFolders(paths, agent)
    : await enabledLinkedSkillFolders(paths.dataDir)
  options.signal?.throwIfAborted()
  const project = workspace && isAbsolute(workspace) ? workspace : null
  if (!folders.length && !project) return []
  const { readLinkedHarnessSkills, readProjectHarnessSkills } = await import('@linksense/ai-adapter/desktop-skills')
  const results = await Promise.allSettled([
    project ? readProjectHarnessSkills({ ...options, workspace: project }) : Promise.resolve([]),
    readLinkedHarnessSkills({ ...options, folders }),
  ])
  options.signal?.throwIfAborted()
  const skills = results.flatMap(result => result.status === 'fulfilled' ? result.value : [])
  return [...new Map(skills.map(skill => [skill.name, skill])).values()]
}
