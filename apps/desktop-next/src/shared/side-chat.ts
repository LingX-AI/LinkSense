import { sideChatSelectionMaximumLength } from '@linksense/shared'
import { z } from 'zod'
import { mentionSpan, sideChatMentionLimit, validMentions } from './project-mentions.ts'

const ulid = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/u)
const sourceText = z.string().trim().min(1).max(sideChatSelectionMaximumLength)
export const sideChatHistoryLimit = 8
export const sideChatTimeoutCode = 'SIDE_CHAT_TIMEOUT'
export type SideChatResult =
  | { state: 'done'; reply: string }
  | { state: 'stopped' }
  | { state: 'failed'; errorCode?: typeof sideChatTimeoutCode; message?: string }
export const sideChatReplyLimit = 24_000
export const sideChatMainMessageLimit = 12_000
const question = z.string().max(12_000)
export type SideChatReference =
  | { path: string; text: string; truncated: boolean }
  | { path: string; entries: string[]; truncated: boolean }
  | { path: string; unavailable: true }
export const sideChatAttachmentSchema = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('image'),
    name: z.string().trim().min(1).max(255),
    mime_type: z.string().min(1).max(160),
    data: z.string().min(1).max(14_000_000),
  }),
  z.strictObject({
    type: z.literal('file'),
    name: z.string().trim().min(1).max(255),
    path: z.string().min(1).max(4096),
  }),
])
export type SideChatAttachment = z.infer<typeof sideChatAttachmentSchema>
const attachments = z.array(sideChatAttachmentSchema).max(20).optional()
const history = z.array(z.strictObject({
  role: z.enum(['user', 'assistant']),
  text: z.string().min(1).max(sideChatReplyLimit),
})).max(sideChatHistoryLimit)
export const sideChatRequestSchema = z.discriminatedUnion('location', [
  z.strictObject({
    location: z.literal('local'), requestId: z.uuid(), taskId: ulid,
    source: z.strictObject({ messageId: ulid, text: sourceText }),
    agent: z.enum(['codex', 'claude']),
    model: z.string().min(1).max(256).optional(),
    effort: z.string().min(1).max(32).optional(),
    question, attachments, history,
    mentions: z.array(mentionSpan).max(sideChatMentionLimit).optional(),
  }),
  z.strictObject({
    location: z.literal('cloud'), requestId: z.uuid(), taskId: z.uuid(),
    source: z.strictObject({ messageId: z.uuid(), text: sourceText }),
    accountScope: z.string().min(1).max(2000),
    question: question.trim(), attachments,
  }),
]).refine(input => input.location !== 'local' || !input.mentions ||
  validMentions(input.question, input.mentions).length === input.mentions.length, { path: ['mentions'] })
  .refine(input => input.question.trim().length > 0 || (input.attachments?.length ?? 0) > 0,
    { message: 'SIDE_CHAT_EMPTY', path: ['question'] })
export type SideChatRequest = z.infer<typeof sideChatRequestSchema>
export type SideChatLocalRequest = Extract<SideChatRequest, { location: 'local' }>
export type SideChatHistory = z.infer<typeof history>
export type SideChatTarget = Omit<SideChatLocalRequest, 'requestId' | 'question' | 'attachments' | 'history' | 'mentions'> |
  Omit<Extract<SideChatRequest, { location: 'cloud' }>, 'requestId' | 'question' | 'attachments'>

export const sideChatActionSchema = z.strictObject({
  requestId: z.uuid(),
  actionId: z.uuid(),
  kind: z.literal('send_to_main_chat'),
  text: z.string().trim().min(1).max(sideChatMainMessageLimit),
})
export type SideChatAction = z.infer<typeof sideChatActionSchema>

export const sideChatActionResultSchema = z.strictObject({
  requestId: z.uuid(),
  actionId: z.uuid(),
  ok: z.boolean(),
})
