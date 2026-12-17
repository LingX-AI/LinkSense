import { z } from 'zod'
import { mentionSpan } from '../../shared/project-mentions.ts'
import { localAgentIdSchema } from '../../shared/local-agents.ts'
import type { ExecutionLocation } from './taskStart'
import { draftQuotesSchema } from './promptQuotes.ts'

export type { MentionSpan } from '../../shared/project-mentions.ts'

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
const draftSchema = z.strictObject({
  text: z.string(), fileNames: z.array(z.string()), projectId: z.string().optional(),
  agent: localAgentIdSchema.optional(),
  quotes: draftQuotesSchema.optional(),
  mentions: z.array(mentionSpan).optional().catch(undefined),
})
type TaskDraft = z.infer<typeof draftSchema>

// Unsent task IDs are reclaimed by the core. Use a stable device key for new local tasks.
export function draftKey(location: ExecutionLocation, taskId: string | null, scope?: string): string {
  return 'linksense.draft.' + JSON.stringify([location, scope ?? null, taskId])
}

export function readDraft(storage: StorageLike, key: string): TaskDraft | null {
  try {
    const raw = storage.getItem(key)
    if (!raw) return null
    return draftSchema.parse(JSON.parse(raw))
  } catch {
    return null
  }
}

// Never re-authorize a local path or save pasted binary data just by restoring a draft.
export function saveDraft(storage: StorageLike, key: string, draft: TaskDraft): void {
  try {
    if (draft.text || draft.fileNames.length || draft.quotes?.length) storage.setItem(key, JSON.stringify(draft))
    else storage.removeItem(key)
  } catch {
    // Restricted or full storage must not prevent working in the current window.
  }
}

// Only an explicit choice in a new task moves text. Files and cloud resources stay at their origin.
export function combineDraftText(saved: string, incoming: string): string {
  if (!incoming || saved === incoming) return saved
  return saved ? saved + '\n\n' + incoming : incoming
}
