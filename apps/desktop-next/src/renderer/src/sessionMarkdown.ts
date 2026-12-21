import type { TFunction } from 'i18next'
import type { Message, Part } from '../../shared/protocol'
import { formatDateTime } from './format.ts'
import { toolOutputText } from '../../shared/tool-output.ts'

export interface SessionMarkdownMeta {
  title?: string | null
  source: 'local' | 'cloud'
  taskId?: string
  project?: string | null
  agent?: string | null
  model?: string | null
  exportedAt?: string
}

function codeFence(content: string, language = ''): string {
  const longest = [...content.matchAll(/`+/g)].reduce((max, match) => Math.max(max, match[0].length), 0)
  const marker = '`'.repeat(Math.max(3, longest + 1))
  return `${marker}${language}\n${content.replace(/\n+$/, '')}\n${marker}`
}

function toolStatus(status: string, t: TFunction): string | null {
  if (status === 'completed') return null
  if (status === 'failed') return t('workspace.failed')
  if (status === 'pending' || status === 'in_progress') return t('workspace.running')
  return status || null
}

function partMarkdown(part: Part, t: TFunction): string {
  switch (part.type) {
    case 'text':
      return part.text.trim()
    case 'thought': {
      const text = part.text.trim()
      if (!text) return ''
      return `<details>\n<summary>${t('sessionExport.thinking')}</summary>\n\n${text}\n\n</details>`
    }
    case 'tool_call': {
      const title = part.title.trim()
      const sections = [`### ${title ? `${t('sessionExport.toolCall')}: ${title}` : t('sessionExport.toolCall')}`]
      const status = toolStatus(part.status, t)
      if (status) sections.push(`**${t('sessionExport.status')}:** ${status}`)
      const output = part.output ? toolOutputText(part.output) : ''
      if (output) sections.push(codeFence(output))
      return sections.join('\n\n')
    }
    case 'error':
      return `**${t('sessionExport.error')}:** ${part.message}`
    case 'file':
      return part.name && part.name !== part.path
        ? `- ${t('sessionExport.attachedFile')}: \`${part.name}\` (\`${part.path}\`)`
        : `- ${t('sessionExport.attachedFile')}: \`${part.path}\``
    case 'image':
      return `![${t('sessionExport.attachedImage')}](data:${part.mime_type};base64,${part.data})`
    case 'event':
      return ''
  }
}

function messageMarkdown(message: Message, t: TFunction): string {
  const body = message.parts.map(part => partMarkdown(part, t)).filter(Boolean).join('\n\n')
  if (!body) return ''
  const heading = message.role === 'user' ? t('sessionExport.user') : t('sessionExport.assistant')
  return `## ${heading}\n\n${body}`
}

/** Renders a session transcript as a standalone Markdown document. */
export function sessionMarkdown(
  messages: readonly Message[],
  meta: SessionMarkdownMeta,
  t: TFunction,
  locale?: string,
): string {
  const details = [
    [t('sessionDetails.project'), meta.project],
    [t('sessionDetails.agent'), meta.agent],
    [t('chat.model.label'), meta.model],
    [t('sessionExport.source'), t(`mode.${meta.source}`)],
    [t('sessionExport.exportedAt'), formatDateTime(meta.exportedAt ?? new Date().toISOString(), undefined, locale)],
  ].filter((row): row is [string, string] => Boolean(row[1]?.trim()))
    .map(([label, value]) => `- **${label}**: ${value}`)
  const header = [`# ${meta.title?.trim() || t('sessionExport.untitled')}`]
  if (details.length) header.push('', ...details)
  const body = messages
    .filter(message => !meta.taskId || message.task_id === meta.taskId)
    .map(message => messageMarkdown(message, t))
    .filter(Boolean)
  return `${header.join('\n')}\n\n---\n\n${body.length ? body.join('\n\n') + '\n' : ''}`
}

export function sessionMarkdownFileName(title: string | null | undefined): string {
  const cleaned = (title ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .replace(/\.+$/, '')
  const base = [...cleaned].slice(0, 80).join('').trim() || 'chat'
  return base.toLowerCase().endsWith('.md') ? base : `${base}.md`
}
