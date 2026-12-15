import { z } from 'zod'
import type { ArtifactReference, Message, PermissionDetails } from '../../shared/protocol'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import type { ExecutionLocation } from './taskStart'
import { artifactName, artifactsFromParts } from './artifactPresentation.ts'
import { fileOutputEvent } from './fileOutputPresentation.ts'
import { cloudFilesFromParts } from './cloudFilePresentation.ts'
import { isToolActive, type ToolPart } from './messagePresentation.ts'

type Change = PermissionDetails['files'][number]
export type ReviewFile = { key: string; name: string; change?: Change } & (
  | { kind: 'file'; path: string }
  | { kind: 'artifact'; reference: ArtifactReference }
  | { kind: 'cloud'; file: LinkSenseCloudFile }
)

const diffBlock = z.object({
  type: z.literal('diff'), path: z.string(), oldText: z.string().nullish(), newText: z.string(),
})
const location = z.object({ path: z.string() })
const textBlock = z.object({ type: z.literal('content'), content: z.object({ type: z.literal('text'), text: z.string() }) })

// The common file.output event authorizes inclusion in the list. Only pair it with
// the corresponding successful edit in the same response. Never render raw tool I/O.
function changeFor(tool: ToolPart | undefined, path: string, codex: boolean): Change | undefined {
  if (tool?.kind !== 'edit' || tool.status !== 'completed' || !Array.isArray(tool.content)) return
  for (const [index, block] of tool.content.entries()) {
    const diff = diffBlock.safeParse(block)
    if (diff.success && diff.data.path === path) {
      return { path, before: diff.data.oldText ?? undefined, after: diff.data.newText }
    }
    // The native driver emits matching location and text blocks for each FileChange.
    if (!codex || tool.locations?.length !== tool.content.length) continue
    const target = location.safeParse(tool.locations[index])
    if (!target.success || target.data.path !== path) continue
    const patch = textBlock.safeParse(block)
    if (patch.success && patch.data.content.text) return { path, diff: patch.data.content.text }
  }
}

type ReviewTool = { key: string; title: string; status: 'completed' | 'failed' | 'running' | 'interrupted' }

// The transcript replaces changed messages. Reuse parsed patches for the others
// without retaining old transcripts or matching by ID across edits or accounts.
const completed = new WeakMap<Message, { source: ExecutionLocation; files: ReviewFile[]; tools: ReviewTool[] }>()

function reviewMessage(message: Message, source: ExecutionLocation) {
  const saved = completed.get(message)
  if (saved?.source === source) return saved
  const files: ReviewFile[] = []
  const tools: ReviewTool[] = []
  const edits = new Map<string, ToolPart>()
  for (const part of message.parts) {
    if (part?.type !== 'tool_call') continue
    if (part.kind === 'edit') edits.set(part.id, part)
    tools.push({
      key: JSON.stringify([message.id, part.id]), title: part.title,
      status: part.status === 'completed' || part.status === 'failed' ? part.status
        : isToolActive(part) && message.status === 'streaming' ? 'running' : 'interrupted',
    })
  }
  if (source === 'cloud') {
    for (const file of cloudFilesFromParts(message.parts, 'cloud.artifact')) {
      if (file.conversation_id === message.task_id && file.kind === 'artifact')
        files.push({ key: file.id, kind: 'cloud', file, name: file.filename })
    }
  } else {
    for (const { artifact } of artifactsFromParts(message.parts.filter(Boolean))) {
      const id = artifact.id || artifact.path || artifact.url
      if (id && (artifact.path || artifact.url)) files.push({
        key: 'artifact:' + id, kind: 'artifact', reference: artifact, name: artifactName(artifact),
      })
    }
    for (const part of message.parts) {
      const event = fileOutputEvent(part)
      if (!event) continue
      for (const path of event.paths) files.push({
        key: 'file:' + path, kind: 'file', path, name: artifactName({ path }),
        change: changeFor(edits.get(event.toolId), path, message.agent === 'codex'),
      })
    }
  }
  const result = { source, files, tools }
  if (message.status !== 'streaming') completed.set(message, result)
  return result
}

export function sessionReview(messages: readonly Message[], taskId: string, source: ExecutionLocation) {
  const files = new Map<string, ReviewFile>()
  const tools: ReviewTool[] = []
  for (const message of messages) {
    if (message.role !== 'assistant' || message.task_id !== taskId) continue
    const review = reviewMessage(message, source)
    for (const tool of review.tools) tools.push(tool)
    for (const file of review.files) {
      files.delete(file.key)
      files.set(file.key, file)
    }
  }
  return { files: [...files.values()].reverse(), tools: tools.reverse() }
}
