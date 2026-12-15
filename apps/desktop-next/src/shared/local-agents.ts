import { z } from 'zod'

// Local CLI identities also appear in saved drafts and encrypted device grants.
export const localAgentIdSchema = z.enum(['claude', 'codex', 'dsh', 'pi'])
export type AgentId = z.infer<typeof localAgentIdSchema>
