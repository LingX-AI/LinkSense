import type { ArtifactReference, Part } from '../../shared/protocol'
import { artifactsFromParts } from './artifactPresentation.ts'

export interface FileOutput {
  key: string
  kind: 'artifact' | 'file'
  reference: ArtifactReference
}

export function fileOutputEvent(part: Part) {
  if (part?.type !== 'event' || part.kind !== 'file.output') return null
  const data = part.data as { schema_version?: unknown; tool_call_id?: unknown; files?: unknown } | null
  if (data?.schema_version !== 1 || typeof data.tool_call_id !== 'string' || !Array.isArray(data.files)) return null
  const paths: string[] = []
  for (const file of data.files) {
    if (typeof file?.path === 'string' && file.path && !file.path.includes('\0')) paths.push(file.path)
  }
  return { toolId: data.tool_call_id, paths }
}

/** Only common host events are renderable; provider tool payloads remain opaque. */
export function fileOutputsFromParts(parts: Part[]): FileOutput[] {
  const outputs = new Map<string, FileOutput>()
  for (const [index, part] of parts.entries()) {
    if (part?.type !== 'event') continue
    for (const item of artifactsFromParts([part])) {
      outputs.set(`artifact:${item.key}`, { key: `artifact:${item.key}`, kind: 'artifact', reference: item.artifact })
    }
    const event = fileOutputEvent(part)
    if (!event) continue
    for (const path of event.paths) {
      outputs.delete(`file:${path}`)
      outputs.set(`file:${path}`, { key: `file:${event.toolId}:${index}:${path}`, kind: 'file', reference: { path } })
    }
  }
  return [...outputs.values()]
}

function pathKey(path: string) {
  return path.replaceAll('\\', '/').replace(/\/+$/u, '')
}

export function withoutChangedFileOutputs(
  outputs: readonly FileOutput[],
  changedPaths: Iterable<string>,
): FileOutput[] {
  const changed = new Set([...changedPaths].map(pathKey))
  return outputs.filter(({ reference }) => !reference.path || !changed.has(pathKey(reference.path)))
}
