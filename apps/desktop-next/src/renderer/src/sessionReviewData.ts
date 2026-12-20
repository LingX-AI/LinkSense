import type { AgentEvent, ArtifactReference, Message } from '../../shared/protocol'
import { parseDevServerPart, type DevServerPartData } from '../../shared/dev-server.ts'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import type { ExecutionLocation } from './taskStart'
import { artifactName, artifactsFromParts } from './artifactPresentation.ts'
import { fileOutputEvent } from './fileOutputPresentation.ts'
import { changeGroups, messageFileEdits, type RecordedEdit } from './fileChanges.ts'
import { cloudFilesFromParts } from './cloudFilePresentation.ts'
import { isToolActive } from './messagePresentation.ts'

export type ReviewFile = { key: string; name: string } & (
  | { kind: 'file'; path: string }
  | { kind: 'artifact'; reference: ArtifactReference }
  | { kind: 'cloud'; file: LinkSenseCloudFile }
)

type ReviewTool = { key: string; title: string; status: 'completed' | 'failed' | 'running' | 'interrupted' }

// The transcript replaces changed messages. Reuse parsed patches for the others
// without retaining old transcripts or matching by ID across edits or accounts.
const completed = new WeakMap<Message, { source: ExecutionLocation; files: ReviewFile[]; tools: ReviewTool[]; edits: RecordedEdit[]; devServers: DevServerPartData[] }>()

function reviewMessage(message: Message, source: ExecutionLocation) {
  const saved = completed.get(message)
  if (saved?.source === source) return saved
  const files: ReviewFile[] = []
  const tools: ReviewTool[] = []
  const devServers: DevServerPartData[] = []
  for (const part of message.parts) {
    if (part?.type === 'event' && part.kind === 'dev_server') {
      const server = parseDevServerPart(part.data)
      if (server) devServers.push(server)
    }
    if (part?.type !== 'tool_call') continue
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
      })
    }
  }
  const result = { source, files, tools, edits: messageFileEdits(message), devServers }
  if (message.status !== 'streaming') completed.set(message, result)
  return result
}

export function sessionReview(messages: readonly Message[], taskId: string, source: ExecutionLocation, backgroundEvents: readonly AgentEvent[] = []) {
  const files = new Map<string, ReviewFile>()
  const devServers = new Map<string, DevServerPartData>()
  const tools: ReviewTool[] = []
  const edits: RecordedEdit[] = []
  for (const message of messages) {
    if (message.role !== 'assistant' || message.task_id !== taskId) continue
    const review = reviewMessage(message, source)
    for (const tool of review.tools) tools.push(tool)
    for (const server of review.devServers) devServers.set(server.id, server)
    for (const edit of review.edits) edits.push(edit)
    for (const file of review.files) {
      files.delete(file.key)
      files.set(file.key, file)
    }
  }
  for (const event of backgroundEvents) {
    if (event.task_id !== taskId || event.kind !== 'runtime.part' || !event.data || typeof event.data !== 'object') continue
    const part = 'part' in event.data ? event.data.part : undefined
    if (!part || typeof part !== 'object' || !('type' in part) || part.type !== 'event' || !('kind' in part) || part.kind !== 'dev_server') continue
    const server = 'data' in part ? parseDevServerPart(part.data) : null
    if (server) devServers.set(server.id, server)
  }
  const changes = changeGroups(edits)
  for (const { path, latest } of changes) {
    if (latest.operation === 'delete') files.delete('file:' + path)
  }
  return { files: [...files.values()].reverse(), tools: tools.reverse(), changes, devServers: [...devServers.values()].reverse() }
}
