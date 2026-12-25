import { commandName, type DesktopCommand } from './commandPresentation.ts'
import type { CloudResource } from './cloudResources.ts'

export interface CloudResourceCommandDescriptions {
  skill: string
  knowledge: string
}

export interface CloudResourceCommands {
  commands: DesktopCommand[]
  byName: Map<string, CloudResource>
}

function skillSlug(resource: CloudResource): string {
  const source = resource.slug?.trim() || resource.name.trim().toLowerCase()
  const slug = source
    .replace(/[^a-z0-9]+/gu, '-')
    .replace(/^-+|-+$/gu, '')
  return slug || resource.id
}

/**
 * Cloud resources are selected as turn resources rather than sent as raw slash
 * text, so each command carries a unique invocation name and keeps the
 * human-facing name for the picker row.
 */
export function buildCloudResourceCommands(
  resources: readonly CloudResource[],
  descriptions: CloudResourceCommandDescriptions,
): CloudResourceCommands {
  const commands: DesktopCommand[] = []
  const byName = new Map<string, CloudResource>()
  const used = new Set<string>()
  for (const resource of resources) {
    if (resource.unavailable || resource.checking) continue
    const base = resource.kind === 'skill' ? `$${skillSlug(resource)}` : `knowledge:${resource.id}`
    let name = base
    let suffix = 1
    while (used.has(name)) name = `${base}-${suffix++}`
    used.add(name)
    const description = resource.description?.trim() ||
      (resource.kind === 'skill' ? descriptions.skill : descriptions.knowledge)
    const command: DesktopCommand = {
      name,
      label: resource.name || resource.id,
      description,
      action: 'cloud-resource',
    }
    commands.push(command)
    byName.set(commandName(command), resource)
  }
  return { commands, byName }
}