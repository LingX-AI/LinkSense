import {
  memo,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
} from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import rehypeHighlight from 'rehype-highlight'
import { useTranslation } from 'react-i18next'
import type { ArtifactReference, Attachment, Message, Part, ProjectFileReference } from '../../shared/protocol'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import { RuntimeActivity } from './RuntimeActivity'
import {
  draftsFromFiles,
  draftsFromParts,
  draftsFromPaths,
  mergeDrafts,
  toAttachment,
  type AttachmentDraft,
} from './attachmentDrafts'
import { markdownComponents } from './MarkdownBlocks'
import { markdownUrlTransform } from './markdownUrlTransform'
import { AttachmentImage } from './AttachmentImage'
import {
  IconBookOpen,
  IconCheck,
  IconChevronRight,
  IconClose,
  IconCopy,
  IconEdit,
  IconFile,
  IconImage,
  IconPlay,
  IconPlus,
  IconRetry,
  IconSearch,
  IconTerminal,
  IconTextShorter,
  IconTools,
  IconWarning,
} from './icons'
import {
  buildWorkTimeline,
  cancelStreamingFrame,
  contextCompactionLabel,
  describeToolGroup,
  initialStreamingText,
  isContextCompaction,
  latestActiveToolId,
  latestLiveReasoning,
  latestLiveToolId,
  liveActivityLabel,
  partitionAssistantParts,
  shouldShowThinking,
  shouldShowWorkStatus,
  shouldExposeToolOutput,
  summarizeWorkDetails,
  splitStableStreamingText,
  streamingRevealStep,
  toolActivityKind,
  type WorkActivity,
  type ToolPart,
} from './messagePresentation'
import { artifactName } from './artifactPresentation'
import { fileOutputsFromParts } from './fileOutputPresentation'
import { toolRichContent } from './toolContentPresentation'
import { cloudFilesFromParts } from './cloudFilePresentation'

interface Props {
  message: Message
  busy: boolean
  latest: boolean
  editing: boolean
  onEdit: (message: Message) => void
  onCancelEdit: () => void
  onSubmitEdit: (message: Message, text: string, attachments: Attachment[]) => Promise<boolean>
  onRetry: (message: Message) => void
  onContinue: () => void
  hideMessageActions?: boolean
  onOpenArtifact?: (artifact: ArtifactReference) => void
  onOpenFile?: (reference: ProjectFileReference) => void
  onOpenCloudFile?: (file: LinkSenseCloudFile) => void
}

type TextPart = Extract<Part, { type: 'text' }>
type ImagePart = Extract<Part, { type: 'image' }>
type FilePart = Extract<Part, { type: 'file' }>

export function MessageItem({
  message,
  busy,
  latest,
  editing,
  onEdit,
  onCancelEdit,
  onSubmitEdit,
  onRetry,
  onContinue,
  hideMessageActions = false,
  onOpenArtifact,
  onOpenFile,
  onOpenCloudFile,
}: Props) {
  const { t } = useTranslation()
  // Parts arrive by index and can be sparse for a moment.
  const parts = message.parts.filter((p): p is Part => Boolean(p))

  if (message.role === 'user') {
    const text = parts
      .filter((p): p is TextPart => p.type === 'text')
      .map((p) => p.text)
      .join('')
    const images = parts.filter((p): p is ImagePart => p.type === 'image')
    const files = parts.filter((p): p is FilePart => p.type === 'file')
    const cloudFiles = cloudFilesFromParts(parts, 'cloud.attachment')
    return (
      <div className="msg msg-user">
        <div className={`msg-user-content${editing ? ' is-editing' : ''}`}>
          {editing ? (
            <InlineMessageEditor
              message={message}
              parts={parts}
              text={text}
              onCancel={onCancelEdit}
              onSubmit={onSubmitEdit}
            />
          ) : (
            <>
              <div className="msg-user-stack">
                {images.length > 0 && (
                  <div className="attach-images">
                    {images.map((p, i) => (
                      <AttachmentImage
                        key={i}
                        mimeType={p.mime_type}
                        data={p.data}
                        index={i}
                      />
                    ))}
                  </div>
                )}
                {files.length > 0 && (
                  <div className="attach-files">
                    {files.map((p, i) => (
                      <span key={i} className="attach-chip" title={p.path}>
                        <IconFile size={13} />
                        {p.name}
                      </span>
                    ))}
                  </div>
                )}
                {cloudFiles.length > 0 && (
                  <div className="attach-files">
                    {cloudFiles.map(file => (
                      <button
                        key={file.id}
                        type="button"
                        className="attach-chip cloud-file-chip"
                        title={`${file.filename} · ${fileSizeLabel(file.size_bytes)}`}
                        onClick={() => onOpenCloudFile?.(file)}
                      >
                        <IconFile size={13} />
                        <span>{file.filename}</span>
                      </button>
                    ))}
                  </div>
                )}
                {text && <div className="bubble">{text}</div>}
              </div>
              <div className="msg-actions msg-user-actions">
                {text && (
                  <CopyAction text={text} label={t('chat.message.copyMessage')} />
                )}
                {!hideMessageActions && (
                  <button
                    type="button"
                    className="msg-action"
                    onClick={() => onEdit(message)}
                    disabled={busy}
                    aria-label={t('chat.message.editMessage')}
                    title={
                      busy
                        ? t('chat.message.stopBeforeEditing')
                        : t('chat.message.editMessage')
                    }
                  >
                    <IconEdit size={15} />
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </div>
    )
  }

  const streaming = message.status === 'streaming'
  const { workParts, visibleParts } = partitionAssistantParts(parts, streaming)
  const showWorkStatus = shouldShowWorkStatus(workParts, streaming)
  const showThinking = shouldShowThinking(parts, streaming)
  const activeToolId = latestLiveToolId(parts, streaming)
  const copyableText = visibleParts
    .filter((part): part is TextPart => part.type === 'text')
    .map((part) => part.text)
    .join('\n\n')
  const artifacts = fileOutputsFromParts(parts)
  const cloudArtifacts = cloudFilesFromParts(parts, 'cloud.artifact')
  return (
    <div className={`msg msg-assistant status-${message.status}`}>
      <div className="msg-body">
        {showWorkStatus && (
          <WorkDetails
            message={message}
            parts={workParts}
            active={streaming && visibleParts.length === 0}
            thinking={showThinking}
          />
        )}
        {visibleParts.map((part, index) => {
          const originalIndex = parts.indexOf(part)
          const key = part.type === 'tool_call' ? `tool:${part.id}` : `${part.type}:${originalIndex}`
          return (
            <PartView
              key={key}
              part={part}
              live={streaming && index === visibleParts.length - 1}
              active={
                (part.type === 'tool_call' && part.id === activeToolId) ||
                (part.type === 'thought' && activeToolId == null && index === visibleParts.length - 1)
              }
            />
          )
        })}
        {artifacts.length > 0 && (
          <div
            className="message-artifacts"
            aria-label={t('chat.message.filesCreatedChanged')}
          >
            {artifacts.map(({ key, kind, reference: artifact }) => (
              <button
                key={key}
                type="button"
                className="artifact-chip"
                title={artifact.path ?? artifact.url}
                onClick={() => kind === 'artifact' ? onOpenArtifact?.(artifact) : artifact.path && onOpenFile?.({ path: artifact.path })}
              >
                <IconFile size={14} />
                <span>{artifactName(artifact, t('chat.message.artifact'))}</span>
                <IconChevronRight size={12} />
              </button>
            ))}
          </div>
        )}
        {cloudArtifacts.length > 0 && (
          <div
            className="message-artifacts"
            aria-label={t('chat.message.filesCreatedCloud')}
          >
            {cloudArtifacts.map(file => (
              <button
                key={file.id}
                type="button"
                className="artifact-chip"
                title={`${file.filename} · ${fileSizeLabel(file.size_bytes)}`}
                onClick={() => onOpenCloudFile?.(file)}
              >
                <IconFile size={14} />
                <span>{file.filename}</span>
                <IconChevronRight size={12} />
              </button>
            ))}
          </div>
        )}
        <RuntimeActivity parts={parts} />
        {message.status === 'cancelled' && (
          <div className="msg-note">{t('chat.message.stopped')}</div>
        )}
        {!streaming && (
          <div className="msg-actions">
            {copyableText && (
              <CopyAction
                text={copyableText}
                label={t('chat.message.copyResponse')}
              />
            )}
            {!hideMessageActions && message.status === 'cancelled' && (
              <button
                type="button"
                className="msg-action msg-action-wide"
                onClick={onContinue}
                disabled={busy || !latest}
                aria-label={t('chat.message.continueResponse')}
                title={
                  latest
                    ? t('chat.message.continueFromStopped')
                    : t('chat.message.onlyLatestStopped')
                }
              >
                <IconPlay size={14} />
                <span>{t('chat.message.continue')}</span>
              </button>
            )}
            {!hideMessageActions && (
              <button
                type="button"
                className="msg-action"
                onClick={() => onRetry(message)}
                disabled={busy || !latest}
                aria-label={t('chat.message.retryResponse')}
                title={
                  busy
                    ? t('chat.message.stopBeforeRetrying')
                    : latest
                      ? t('chat.message.retryResponse')
                      : t('chat.message.editEarlierPrompt')
                }
              >
                <IconRetry size={15} />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}

function fileSizeLabel(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  }
  return `${(bytes / (1024 * 1024)).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`
}

function InlineMessageEditor({
  message,
  parts,
  text: initialText,
  onCancel,
  onSubmit,
}: {
  message: Message
  parts: Part[]
  text: string
  onCancel: () => void
  onSubmit: (message: Message, text: string, attachments: Attachment[]) => Promise<boolean>
}) {
  const { t } = useTranslation()
  const [text, setText] = useState(initialText)
  const [attachments, setAttachments] = useState<AttachmentDraft[]>(() =>
    draftsFromParts(parts, t),
  )
  const [notice, setNotice] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const hasContent = text.trim().length > 0 || attachments.length > 0

  const addFiles = (files: Iterable<File>) => {
    if (submittingRef.current) return
    void draftsFromFiles(files, t).then(({ drafts, notices }) => {
      setAttachments((current) => {
        const merged = mergeDrafts(current, drafts)
        const allNotices = [
          ...notices,
          ...merged.duplicateNames.map((name) =>
            t('chat.composer.duplicateAttached', { name }),
          ),
        ]
        setNotice(allNotices.length ? allNotices.join('. ') : null)
        return merged.drafts
      })
    })
  }

  const pickFiles = async () => {
    if (submittingRef.current) return
    const paths = await window.linksense.pickFiles()
    if (paths.length === 0) return
    setAttachments((current) => {
      const merged = mergeDrafts(current, draftsFromPaths(paths))
      setNotice(
        merged.duplicateNames.length
          ? t('chat.composer.duplicateSkipped', {
              count: merged.duplicateNames.length,
            })
          : null,
      )
      return merged.drafts
    })
  }

  const submit = async () => {
    if (!hasContent || submittingRef.current) return
    submittingRef.current = true
    setSubmitting(true)
    try {
      const sent = await onSubmit(message, text.trim(), attachments.map(toAttachment))
      if (sent) return
    } catch {
      // The parent normally reports RPC errors; keep the editor recoverable either way.
    }
    submittingRef.current = false
    setSubmitting(false)
  }

  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...event.clipboardData.files]
    if (files.length === 0) return
    event.preventDefault()
    addFiles(files)
  }

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault()
    setDragging(false)
    addFiles(event.dataTransfer.files)
  }

  return (
    <div
      className={`inline-editor${dragging ? ' dragging' : ''}${submitting ? ' is-submitting' : ''}`}
      aria-busy={submitting}
      onDragOver={(event) => {
        event.preventDefault()
        if (!dragging) setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      {attachments.length > 0 && (
        <div className="attachments">
          {attachments.map((attachment) => (
            <div
              key={attachment.id}
              className={`attach attach-${attachment.type}`}
              title={attachment.type === 'file' ? attachment.path : attachment.name}
            >
              {attachment.type === 'image' ? (
                <img
                  src={`data:${attachment.mime_type};base64,${attachment.data}`}
                  alt={attachment.name}
                />
              ) : (
                <>
                  <IconFile size={14} />
                  <span className="attach-name">{attachment.name}</span>
                </>
              )}
              <button
                type="button"
                className="attach-remove"
                aria-label={t('chat.composer.removeAttachment', {
                  name: attachment.name,
                })}
                onClick={() =>
                  setAttachments((current) =>
                    current.filter((candidate) => candidate.id !== attachment.id),
                  )
                }
              >
                <IconClose size={11} />
              </button>
            </div>
          ))}
        </div>
      )}
      {notice && (
        <div className="attachment-notice" role="status">
          <IconWarning size={13} />
          <span>{notice}</span>
          <button
            type="button"
            className="icon-btn small"
            onClick={() => setNotice(null)}
            aria-label={t('chat.composer.dismissNotice')}
          >
            <IconClose size={12} />
          </button>
        </div>
      )}
      <textarea
        autoFocus
        rows={1}
        value={text}
        aria-label={t('chat.message.editMessage')}
        readOnly={submitting}
        onChange={(event) => setText(event.target.value)}
        onPaste={onPaste}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            if (submitting) return
            event.preventDefault()
            onCancel()
            return
          }
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault()
            void submit()
          }
        }}
      />
      <div className="inline-editor-footer">
        <button
          type="button"
          className="inline-editor-add"
          onClick={() => void pickFiles()}
          disabled={submitting}
          aria-label={t('chat.composer.addFilesAria')}
          title={t('chat.composer.addFilesAria')}
        >
          <IconPlus size={16} />
        </button>
        <div className="inline-editor-actions">
          <button
            type="button"
            className="inline-editor-button"
            onClick={onCancel}
            disabled={submitting}
          >
            {t('chat.message.cancel')}
          </button>
          <button
            type="button"
            className="inline-editor-button inline-editor-submit"
            onClick={() => void submit()}
            disabled={!hasContent || submitting}
            title={t('chat.message.replaceResend')}
          >
            <span>{t('chat.message.send')}</span>
          </button>
        </div>
      </div>
    </div>
  )
}

function CopyAction({ text, label }: { text: string; label: string }) {
  const { t } = useTranslation()
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1600)
    } catch {
      // Clipboard permission failures are intentionally quiet; the control remains usable.
    }
  }
  return (
    <button
      type="button"
      className="msg-action"
      onClick={() => void copy()}
      aria-label={copied ? t('chat.message.copied') : label}
      title={copied ? t('chat.message.copied') : label}
    >
      {copied ? <IconCheck size={15} /> : <IconCopy size={15} />}
    </button>
  )
}

function PartView({ part, live, active }: { part: Part; live: boolean; active: boolean }) {
  const { t } = useTranslation()
  switch (part.type) {
    case 'text':
      return <StreamingMarkdown text={part.text} live={live} />
    case 'thought':
      return <WorkStatus part={part} active={live && active} />
    case 'tool_call':
      return (
        <ActivityRow
          active={active}
          activity={{
            kind: toolActivityKind(part),
            tools: [part],
            label: isContextCompaction(part)
              ? contextCompactionLabel(part, t)
              : describeToolGroup([part], t),
          }}
        />
      )
    case 'error':
      return <div className="msg-error">{part.message}</div>
    case 'event':
      // Kept verbatim from the agent; nothing renders it yet.
      return null
    case 'image':
    case 'file':
      // Attachments belong to user messages; nothing to show on an assistant turn.
      return null
  }
}

const MarkdownFragment = memo(function MarkdownFragment({ text }: { text: string }) {
  if (!text) return null
  return (
    <Markdown
      urlTransform={markdownUrlTransform}
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeHighlight]}
      components={markdownComponents}
    >
      {text}
    </Markdown>
  )
})

const MarkdownContent = memo(function MarkdownContent({ text, live }: { text: string; live: boolean }) {
  return (
    <div className={`md${live ? ' md-live' : ''}`}>
      <MarkdownFragment text={text} />
    </div>
  )
})

/** Smooth bursty deltas and keep completed Markdown blocks out of the hot render region. */
function StreamingMarkdown({ text, live }: { text: string; live: boolean }) {
  const initialText = initialStreamingText(text, live)
  const [frameText, setFrameText] = useState(initialText)
  const latestText = useRef(text)
  const renderedText = useRef(initialText)
  const frame = useRef<number | null>(null)

  useEffect(() => {
    latestText.current = text
    if (renderedText.current === latestText.current) return
    if (frame.current !== null) return
    const renderFrame = () => {
      const next = streamingRevealStep(renderedText.current, latestText.current)
      renderedText.current = next
      setFrameText(next)
      if (next === latestText.current) frame.current = null
      else frame.current = requestAnimationFrame(renderFrame)
    }
    frame.current = requestAnimationFrame(renderFrame)
  }, [live, text])

  useEffect(
    () => () => {
      cancelStreamingFrame(frame, cancelAnimationFrame)
    },
    [],
  )

  const visuallyStreaming = live || frameText !== text
  if (!visuallyStreaming) return <MarkdownContent text={text} live={false} />
  const { stable, tail } = splitStableStreamingText(frameText)
  return (
    <div className="md md-live">
      <MarkdownFragment text={stable} />
      <MarkdownFragment text={tail} />
    </div>
  )
}

function ThinkingActivity() {
  const { t } = useTranslation()
  return (
    <div className="thinking" role="status" aria-live="polite">
      <span className="thinking-label">{t('chat.message.thinking')}</span>
    </div>
  )
}

function WorkStatus({
  part,
  active,
}: {
  part: Extract<Part, { type: 'thought' }>
  active: boolean
}) {
  if (!part.text.trim()) return null
  return (
    <div
      className={`work-details-status md${active ? ' activity-shimmer' : ''}`}
      role={active ? 'status' : undefined}
      aria-live={active ? 'polite' : undefined}
    >
      <Markdown urlTransform={markdownUrlTransform} remarkPlugins={[remarkGfm]} components={markdownComponents}>
        {part.text}
      </Markdown>
    </div>
  )
}

/** Tool output is shown verbatim in a monospace box; a wrapping code fence is noise. */
function unfence(text: string): string {
  const m = /^```[^\n]*\n([\s\S]*?)\n?```\s*$/.exec(text.trim())
  return m ? m[1] : text
}

function ToolIcon({ part, size = 14 }: { part: ToolPart; size?: number }) {
  const kind = toolActivityKind(part)
  const Icon =
    kind === 'compaction'
      ? IconTextShorter
      : kind === 'execute'
      ? IconTerminal
      : kind === 'search'
        ? IconSearch
        : kind === 'view'
          ? IconImage
          : kind === 'read'
            ? IconBookOpen
            : kind === 'edit'
              ? IconEdit
              : kind === 'load'
                ? IconTools
                : IconFile
  return <Icon size={size} className="tool-icon" />
}

function ToolTitle({ part }: { part: ToolPart }) {
  const { t } = useTranslation()
  const raw = part.title.trim()
  const title = raw || t('chat.message.toolFallback')
  const command =
    toolActivityKind(part) === 'execute' &&
    raw !== '' &&
    !/^(ran|running)\b/i.test(raw)
  if (!command) return <>{title}</>
  const running = part.status === 'pending' || part.status === 'in_progress'
  return (
    <>
      <span className="tool-title-verb">
        {running ? t('chat.message.running') : t('chat.message.ran')}
      </span>
      <code>{title}</code>
    </>
  )
}

function ToolCall({ part }: { part: ToolPart }) {
  const { t } = useTranslation()
  const richContent = toolRichContent(part)
  const hasRichContent =
    richContent.texts.length +
      richContent.images.length +
      richContent.audio.length +
      richContent.resources.length >
    0
  const [openOverride, setOpenOverride] = useState<boolean | null>(null)
  const open = openOverride ?? hasRichContent

  if (isContextCompaction(part)) {
    const active = part.status === 'pending' || part.status === 'in_progress'
    return (
      <div
        className={`tool-activity-row tool-compaction${active ? ' is-active' : ''}`}
        role="status"
        aria-live="polite"
      >
        <ToolIcon part={part} size={15} />
        <span className="tool-activity-title">
          {contextCompactionLabel(part, t)}
        </span>
      </div>
    )
  }
  const expandable = shouldExposeToolOutput(part) || hasRichContent
  const statusLabel = part.status === 'failed' ? t('chat.message.failed') : null
  const statusForAria =
    part.status === 'pending'
      ? t('chat.message.toolStatus.pending')
      : part.status === 'in_progress'
        ? t('chat.message.toolStatus.inProgress')
        : part.status === 'completed'
          ? t('chat.message.toolStatus.completed')
          : part.status === 'failed'
            ? t('chat.message.toolStatus.failed')
            : t('chat.message.toolStatus.unknown')
  return (
    <div className={`tool tool-${part.status}`}>
      <button
        type="button"
        className="tool-row"
        onClick={() => expandable && setOpenOverride(!open)}
        disabled={!expandable}
        aria-label={`${part.title.trim() || t('chat.message.toolFallback')}: ${statusForAria}${
          expandable ? t('chat.message.viewOutput') : ''
        }`}
        title={expandable ? t('chat.message.viewToolOutput') : undefined}
      >
        <ToolIcon part={part} />
        <span className="tool-title">
          <ToolTitle part={part} />
        </span>
        <span className="tool-dot" />
        {statusLabel && <span className="tool-status-label">{statusLabel}</span>}
        {expandable && (
          <IconChevronRight size={12} className={`tool-caret${open ? ' open' : ''}`} />
        )}
      </button>
      {open && part.output && <pre className="tool-output">{unfence(part.output)}</pre>}
      {open && !part.output && richContent.texts.map((text, index) => (
        <pre className="tool-output" key={`text-${index}`}>{text}</pre>
      ))}
      {open && richContent.images.length > 0 && (
        <div className="tool-rich-images">
          {richContent.images.map((image, index) => (
            <AttachmentImage
              key={`${image.mimeType}-${image.uri ?? index}`}
              mimeType={image.mimeType}
              data={image.data}
              index={index}
            />
          ))}
        </div>
      )}
      {open && richContent.audio.map((audio, index) => (
        <audio
          className="tool-rich-audio"
          controls
          key={`${audio.mimeType}-${index}`}
          src={`data:${audio.mimeType};base64,${audio.data}`}
        >
          {t('chat.message.audioOutput')}
        </audio>
      ))}
      {open && richContent.resources.length > 0 && (
        <div className="tool-rich-resources">
          {richContent.resources.map((resource) =>
            resource.uri.startsWith('https://') ? (
              <button
                type="button"
                key={resource.uri}
                onClick={() => void window.linksense.openExternal(resource.uri)}
                title={resource.uri}
              >
                <IconFile size={13} />
                {resource.name}
              </button>
            ) : (
              <span key={resource.uri} title={resource.uri}>
                <IconFile size={13} />
                {resource.name}
              </span>
            ),
          )}
        </div>
      )}
    </div>
  )
}

function ActivityRow({ activity, active }: { activity: WorkActivity; active: boolean }) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const failed = activity.tools.filter((tool) => tool.status === 'failed').length
  const compaction = activity.kind === 'compaction'
  const expandable = !compaction
  const label = active
    ? liveActivityLabel(activity.tools, latestActiveToolId(activity.tools), t)
    : activity.label
  return (
    <div className={`tool-activity${active ? ' is-active' : ''}${failed ? ' has-failure' : ''}`}>
      <button
        type="button"
        className="tool-activity-row"
        disabled={!expandable}
        onClick={() => expandable && setOpen((value) => !value)}
        aria-expanded={expandable ? open : undefined}
      >
        <ToolIcon part={activity.tools[0]} size={15} />
        <span className={`tool-activity-title${active ? ' activity-shimmer' : ''}`}>
          {label}
        </span>
        {failed > 0 && (
          <span className="tool-status-label">
            {t('chat.message.failedCount', { count: failed })}
          </span>
        )}
        {expandable && (
          <IconChevronRight size={12} className={`tool-caret${open ? ' open' : ''}`} />
        )}
      </button>
      {expandable && (
        <AnimatedDisclosure open={open} className="tool-activity-details">
          {activity.tools.map((tool) => (
            <ToolCall key={tool.id} part={tool} />
          ))}
        </AnimatedDisclosure>
      )}
    </div>
  )
}

function AnimatedDisclosure({
  open,
  className,
  children,
}: {
  open: boolean
  className: string
  children: ReactNode
}) {
  const contentRef = useRef<HTMLDivElement>(null)
  const [height, setHeight] = useState(0)

  useEffect(() => {
    const element = contentRef.current
    if (!element) return
    const update = () => setHeight(element.scrollHeight)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (contentRef.current) contentRef.current.inert = !open
  }, [open])

  return (
    <div
      className={`animated-disclosure${open ? ' is-open' : ''}`}
      style={{ height: open ? height : 0 }}
      aria-hidden={!open}
    >
      <div ref={contentRef} className={className}>
        {children}
      </div>
    </div>
  )
}

function elapsedSince(createdAt: string): number {
  const startedAt = Date.parse(createdAt)
  return Number.isFinite(startedAt) ? Math.max(0, Date.now() - startedAt) : 0
}

function WorkDetails({
  message,
  parts,
  active,
  thinking,
}: {
  message: Message
  parts: Part[]
  active?: boolean
  thinking?: boolean
}) {
  const { t } = useTranslation()
  const streaming = message.status === 'streaming'
  const [liveDuration, setLiveDuration] = useState(() => elapsedSince(message.created_at))
  const [open, setOpen] = useState(Boolean(active))
  const [previousActive, setPreviousActive] = useState(Boolean(active))

  if (Boolean(active) !== previousActive) {
    setPreviousActive(Boolean(active))
    setOpen(Boolean(active))
  }

  useEffect(() => {
    if (!streaming) return
    const update = () => setLiveDuration(elapsedSince(message.created_at))
    update()
    const timer = window.setInterval(update, 1000)
    return () => window.clearInterval(timer)
  }, [message.created_at, streaming])

  const duration = streaming ? liveDuration : message.duration_ms
  const summary = summarizeWorkDetails(duration, streaming, t)
  const timeline = buildWorkTimeline(parts, t)
  const activeToolId = latestLiveToolId(parts, streaming && Boolean(active))
  const liveReasoning = latestLiveReasoning(parts, streaming && Boolean(active))

  if (timeline.length === 0) {
    return (
      <div className="work-details work-details-static">
        <div className="work-details-summary" role="status" aria-live="polite">
          {summary}
        </div>
        {liveReasoning ? <WorkStatus part={liveReasoning} active /> : thinking && <ThinkingActivity />}
      </div>
    )
  }

  return (
    <div className={`work-details${open ? ' is-open' : ''}`}>
      <button
        type="button"
        className="work-details-toggle"
        data-tooltip-ignore="true"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <span>{summary}</span>
        <IconChevronRight size={13} className="work-details-caret" />
      </button>
      <AnimatedDisclosure open={open} className="work-details-body">
        {timeline.map((entry) => {
          if (entry.type === 'activity') {
            return (
              <ActivityRow
                key={`activity:${entry.activity.tools.map((tool) => tool.id).join(':')}`}
                activity={entry.activity}
                active={entry.activity.tools.some((tool) => tool.id === activeToolId)}
              />
            )
          }
          const part = entry.part
          if (part.type === 'error') {
            return (
              <div key={`error:${entry.partIndex}`} className="msg-error">
                {part.message}
              </div>
            )
          }
          const content = part.text
          if (!content) return null
          return (
            <div key={`${part.type}:${entry.partIndex}`} className="work-details-narrative md">
              <Markdown urlTransform={markdownUrlTransform} remarkPlugins={[remarkGfm]} components={markdownComponents}>
                {content}
              </Markdown>
            </div>
          )
        })}
        {liveReasoning && <WorkStatus part={liveReasoning} active />}
        {thinking && <ThinkingActivity />}
      </AnimatedDisclosure>
    </div>
  )
}
