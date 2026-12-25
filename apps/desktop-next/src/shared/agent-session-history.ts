/** Local-only history discovered in Codex and Claude CLI session files. */
export type AgentSessionHistorySource = 'codex' | 'claude'

export interface AgentSessionHistoryEntry {
  key: string
  agent: AgentSessionHistorySource
  sessionId: string
  title: string
  preview: string
  cwd: string | null
  branch: string | null
  model: string | null
  messageCount: number
  updatedAt: string
  filePath: string
  resumeCommand: string
}

export interface AgentSessionHistoryResult {
  entries: AgentSessionHistoryEntry[]
  scannedFiles: number
  skippedFiles: number
}

export interface AgentSessionImportInput {
  filePath: string
  agent: AgentSessionHistorySource
}

export interface AgentSessionImportResult {
  task: import('./protocol').Task
  project: import('./protocol').Project | null
}

export interface ImportedTranscriptMessage {
  role: 'user' | 'assistant'
  text: string
  created_at: string | null
}