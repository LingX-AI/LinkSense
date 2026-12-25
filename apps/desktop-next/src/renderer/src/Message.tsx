import {
  memo,
  useContext,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type DragEvent,
  type ReactNode,
} from 'react'
import {
  ATTACH_CHIP_CLASS,
  ATTACH_CLASS,
  ATTACH_FILES_CLASS,
  ATTACH_FILE_CLASS,
  ATTACH_IMAGES_CLASS,
  ATTACH_IMAGE_CLASS,
  ATTACHMENT_NOTICE_CLASS,
  ATTACHMENTS_CLASS,
  ATTACH_NAME_CLASS,
  ATTACH_REMOVE_CLASS,
} from './attachmentClasses'
import Markdown from 'react-markdown'
import { motion, useSpring, useTransform } from 'motion/react'
import remarkGfm from 'remark-gfm'
import { useTranslation } from 'react-i18next'
import { FailureNotice } from './FailureNotice'
import { Tooltip } from './Tooltip'
import type { ArtifactReference, Attachment, Message, Part, ProjectFileReference } from '../../shared/protocol'
import type { LinkSenseCloudFile } from '../../shared/linksense'
import type { PublicKnowledgeCitation } from '@linksense/shared'
import { PlanActivity } from './PlanActivity'
import {
  TraceCollapsible,
  TraceCollapsibleContent,
  TraceCollapsibleTrigger,
  TraceIcon,
  TraceLine,
  TraceTitle,
} from '@/components/ui/trace'
import { CodeBlock, CodeBlockActions, CodeBlockContent, CodeBlockCopyButton } from '@/components/ui/code-block'
import { RuntimeActivity } from './RuntimeActivity'
import thinkingOrb from '../../../../web/src/assets/figma/thinking-orb.webp'
import thinkingStill from '../../../../web/src/assets/figma/thinking-orb.svg'
import {
  draftsFromFiles,
  draftsFromParts,
  draftsFromPaths,
  mergeDrafts,
  toAttachment,
  type AttachmentDraft,
} from './attachmentDrafts'
import { AssistantRichOutputContext, knowledgeCitationRemarkPlugin, markdownComponents, useKnowledgeCitations } from './MarkdownBlocks'
import { MARKDOWN_PROSE, MESSAGE_PROSE, NARRATIVE_PROSE } from './markdownProse'
import { RichOutputResourcePreview } from './RichOutput'
import { MessageMentions } from './MessageMentions'
import { markdownUrlTransform } from './markdownUrlTransform'
import { AttachmentImage } from './AttachmentImage'
import {
  BookOpenIcon,
  ArrowDownIcon,
  CirclePauseIcon,
  Clock3Icon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  XIcon,
  CopyIcon,
  PencilIcon,
  FileIcon,
  ImageIcon,
  PlayIcon,
  PlusIcon,
  RotateCwIcon,
  SearchIcon,
  SquareTerminalIcon,
  ListCollapseIcon,
  WrenchIcon,
  TriangleAlertIcon,
} from 'lucide-react'
import { PreviewFileIcon } from './PreviewTabs'
import { cloudFileSize } from './cloudAttachments'
import {
  buildWorkTimeline,
  cancelStreamingFrame,
  contextCompactionLabel,
  formatWorkDuration,
  describeToolGroup,
  initialStreamingText,
  isContextCompaction,
  latestActiveToolId,
  settleFinishedToolParts,
  latestLiveReasoning,
  latestReasoningLine,
  latestLiveToolId,
  liveActivityLabel,
  splitUserMessageText,
  partitionAssistantParts,
  shouldShowThinking,
  shouldShowWorkStatus,
  summarizeWorkDetails,
  splitStableStreamingText,
  streamingRevealStep,
  toolActivityKind,
  toolStepCommand,
  toolStepSummary,
  type WorkActivity,
  type ToolPart,
  type WorkTimelineEntry,
} from './messagePresentation'
import { artifactName } from './artifactPresentation'
import { TranscriptViewContext } from './TranscriptViewContext'
import { fileOutputsFromParts, withoutChangedFileOutputs } from './fileOutputPresentation'
import { MessageChanges } from './ChangeReview'
import { browserUrl } from '../../shared/in-app-browser'
import { changeGroups, messageFileEdits } from './fileChanges'
import { toolRichContent } from './toolContentPresentation'
import { storedToolOutputText } from '../../shared/tool-output'
import { cloudFilesFromParts } from './cloudFilePresentation'
import { readMessageOutput, type MessageOutput } from './messageOutput'
import { messageVersions } from './messageVersions'
import { Brain, MessageSquarePlus } from 'lucide-react'
import { quoteLimit, readPromptQuotes } from './promptQuotes'
import { SentQuote, type SideChatSource } from './MessageSelection'
import { CompactionActivity } from './CompactionActivity'
import { assistantMessageClipboard, writeProseClipboard } from './proseClipboard'
import { Button, IconButton } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'

interface Props {
  message: Message
  outputTokens?: bigint
  projectPath?: string | null
  busy: boolean
  hideChanges?: boolean
  waiting?: boolean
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
  cloudMentionFiles?: ReadonlyMap<string, LinkSenseCloudFile | null>
  onOpenCloudFile?: (file: LinkSenseCloudFile) => void
  onOpenCitation?: (citation: PublicKnowledgeCitation) => void
  onAddReview?: (request: string) => void
  onOpenChanges?: (messageId: string, path: string | undefined, trigger: HTMLButtonElement) => void
  onSideChat?: (source: SideChatSource) => void
  onOpenUrl?: (url: string) => Promise<void> | void
  onManageModels?: () => void
  reviewScope?: string
  extraActions?: ReactNode
  revealActions?: boolean
}

type TextPart = Extract<Part, { type: 'text' }>
type ImagePart = Extract<Part, { type: 'image' }>
type FilePart = Extract<Part, { type: 'file' }>

const EMPTY_CITATIONS: readonly PublicKnowledgeCitation[] = []
const EMPTY_CLOUD_FILES: readonly LinkSenseCloudFile[] = []
const MARKDOWN_REMARK_PLUGINS = [remarkGfm]
const EMPTY_TIMELINE: WorkTimelineEntry[] = []
const PARTIAL_PRE = ({ children }: { children?: ReactNode }) => <pre>{children}</pre>
// Syntax highlighting and diagram generation wait until the block is stable.
const partialMarkdown = { ...markdownComponents, pre: PARTIAL_PRE }

function ResultFile({ name, fileName, size, onOpen }: {
  name: string
  fileName: string
  size?: number
  onOpen: () => void
}) {
  const { t } = useTranslation()
  const format = fileName.match(/\.([a-z0-9]{1,12})$/iu)?.[1].toUpperCase()
  return (
    <IconButton bare
      className="artifact-chip min-w-0 min-h-[60px] flex items-center gap-[9px] py-1.5 pr-3 pl-2.5 border border-edge rounded-[13px] text-ink text-left"
      type="button"
      aria-label={name}
      onClick={onOpen}
    >
      <span className="artifact-file-symbol flex-none grid w-9 h-9 place-items-center">
        <PreviewFileIcon name={fileName} size={24} />
      </span>
      <span className="artifact-file-body flex-1 grid gap-0.5 min-w-0 text-[13px] font-medium leading-[19px]">
        <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{name}</span>
        <small className="text-muted text-xs font-normal leading-[18px]">{format ?? t('chat.message.artifact')}{size !== undefined && <> · {cloudFileSize(size)}</>}</small>
      </span>
      <ChevronRightIcon size={16} />
    </IconButton>
  )
}

function UserSteerMessage({ text, contentId, taskId, cloudMentionFiles, onOpenCloudFile, onOpenUrl, revealActions }: {
  text: string
  contentId: string
  taskId: string
  cloudMentionFiles?: ReadonlyMap<string, LinkSenseCloudFile | null>
  onOpenCloudFile?: (file: LinkSenseCloudFile) => void
  onOpenUrl?: (url: string) => Promise<void> | void
  revealActions?: boolean
}) {
  const { t } = useTranslation()
  const [actionsReady, setActionsReady] = useState(false)
  const prompt = readPromptQuotes(text)
  const actionsMounted = actionsReady || revealActions
  return (
    <div className="msg msg-user flex justify-end" onMouseEnter={() => setActionsReady(true)} onFocusCapture={() => setActionsReady(true)}>
      <div className="msg-user-content w-full flex flex-col items-end min-w-0">
        <div className="msg-user-stack flex flex-col items-end min-w-0 max-w-[min(82%,596px)] [@container(max-width:440px)]:max-w-[90%] gap-2">
          {prompt.quotes.map((quote, index) => (
            <SentQuote key={quote + index} text={quote} />
          ))}
          {prompt.body && (
            <div
              className="bubble max-w-full min-h-9 px-[13px] py-2 rounded-2xl bg-bubble whitespace-pre-wrap [overflow-wrap:anywhere] text-[14px] leading-[22px]"
              data-quote-content={contentId}
            >
              <MessageMentions text={prompt.body} taskId={taskId}
                cloudFiles={cloudMentionFiles} onOpenCloudFile={onOpenCloudFile}
                onOpenUrl={onOpenUrl} />
            </div>
          )}
        </div>
        {actionsMounted && text && (
          <div className="msg-actions flex items-center flex-wrap gap-0.5 min-h-7 opacity-0 pointer-events-none msg-user-actions justify-end">
            <CopyAction text={text} label={t('chat.message.copyMessage')} />
          </div>
        )}
      </div>
    </div>
  )
}

export function MessageItem({
  message: activeMessage,
  outputTokens,
  projectPath,
  busy,
  hideChanges,
  waiting,
  latest: activeLatest,
  editing,
  onEdit,
  onCancelEdit,
  onSubmitEdit,
  onRetry,
  onContinue,
  hideMessageActions = false,
  onOpenArtifact,
  onOpenFile,
  cloudMentionFiles,
  onOpenCloudFile,
  onOpenCitation,
  onAddReview,
  onOpenChanges,
  onSideChat,
  onOpenUrl,
  onManageModels,
  reviewScope,
  extraActions,
  revealActions = false,
}: Props) {
  const { t } = useTranslation()
  const versions = useMemo(() => messageVersions(activeMessage), [activeMessage])
  const [selectedVersionId, setSelectedVersionId] = useState<string | null>(null)
  const message = (selectedVersionId && versions.find((version) => version.id === selectedVersionId)) || activeMessage
  const viewingRevision = message.id !== activeMessage.id
  const latest = activeLatest && !viewingRevision
  const versionIndex = Math.max(0, versions.findIndex((version) => version.id === message.id))
  const selectVersion = (index: number) => {
    const target = versions[index]
    if (!target) return
    setSelectedVersionId(target.id === activeMessage.id ? null : target.id)
  }
  const [actionsReady, setActionsReady] = useState(false)
  const bodyRef = useRef<HTMLDivElement>(null)
  // Parts arrive by index and can be sparse for a moment.
  const parts = useMemo(
    () => settleFinishedToolParts(message.parts.filter((p): p is Part => Boolean(p)), message.status),
    [message.parts, message.status],
  )
  const streaming = message.status === 'streaming'
  const citations = message.knowledge_citations ?? EMPTY_CITATIONS
  const citationsByNumber = useMemo(() => new Map(citations.map(citation => [citation.citation_no, citation])), [citations])
  const renderCitation = useCallback((number: number): ReactNode => {
    const citation = citationsByNumber.get(number)
    if (!citation) return <span className="rich-output-citation">{number}</span>
    return (
      <IconButton bare
        type="button"
        className="knowledge-citation-badge"
        onClick={() => onOpenCitation?.(citation)}
      >
        {number}
      </IconButton>
    )
  }, [citationsByNumber, onOpenCitation])

  if (message.role === 'user') {
    const { text, steers } = splitUserMessageText(parts)
    const images = parts.filter((p): p is ImagePart => p.type === 'image')
    const files = parts.filter((p): p is FilePart => p.type === 'file')
    const cloudFiles = cloudFilesFromParts(parts, 'cloud.attachment')
    const prompt = readPromptQuotes(text)
    const userHasActions = Boolean(text) || !hideMessageActions
    const actionsMounted = actionsReady || revealActions
    return (
      <div className="flex flex-col gap-3.5 min-w-0">
      <div className="msg msg-user flex justify-end" onMouseEnter={() => setActionsReady(true)} onFocusCapture={() => setActionsReady(true)}>
        <div className={`msg-user-content w-full flex flex-col items-end min-w-0${editing ? ' is-editing' : ''}`}>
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
              <div className="msg-user-stack flex flex-col items-end min-w-0 max-w-[min(82%,596px)] [@container(max-width:440px)]:max-w-[90%] gap-2">
                {(message.selected_capabilities?.length || message.selected_knowledge_base_ids?.length) ? (
                  <div className="message-selected-resources" aria-label={t('chat.message.selectedResources')}>
                    {message.selected_capabilities?.map(capability => (
                      <span className="message-resource-chip" key={capability.id}>{capability.name}</span>
                    ))}
                    {message.selected_knowledge_base_ids?.map(id => (
                      <span className="message-resource-chip" key={id}>{t('chat.message.knowledgeBase')} · {id.slice(0, 8)}</span>
                    ))}
                  </div>
                ) : null}
                {images.length > 0 && (
                  <div className={ATTACH_IMAGES_CLASS}>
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
                  <div className={ATTACH_FILES_CLASS}>
                    {files.map(p => (
                      <span key={p.path} className={ATTACH_CHIP_CLASS}>
                        <PreviewFileIcon name={p.name} />
                        <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{p.name}</span>
                      </span>
                    ))}
                  </div>
                )}
                {cloudFiles.length > 0 && (
                  <div className={ATTACH_FILES_CLASS}>
                    {cloudFiles.map(file => (
                      <IconButton bare
                        key={file.id}
                        type="button"
                        className={`${ATTACH_CHIP_CLASS} cloud-file-chip text-left`}
                        onClick={() => onOpenCloudFile?.(file)}
                      >
                        <PreviewFileIcon name={file.filename} />
                        <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">{file.filename}</span>
                      </IconButton>
                    ))}
                  </div>
                )}
                {prompt.quotes.map((quote, index) => (
                  <SentQuote key={quote + index} text={quote} />
                ))}
                {prompt.body && <div className="bubble max-w-full min-h-9 px-[13px] py-2 rounded-2xl bg-bubble whitespace-pre-wrap [overflow-wrap:anywhere] text-[14px] leading-[22px]" data-quote-content="body">
                  <MessageMentions text={prompt.body} taskId={message.task_id}
                    cloudFiles={cloudMentionFiles} onOpenCloudFile={onOpenCloudFile}
                    onOpenUrl={onOpenUrl} />
                </div>}
              </div>
              <div className={`msg-actions flex items-center flex-wrap gap-0.5 min-h-7 opacity-0 pointer-events-none msg-user-actions justify-end${!actionsMounted && userHasActions ? ' is-lazy' : ''}`}>
                {actionsMounted && text && (
                  <CopyAction text={text} label={t('chat.message.copyMessage')} />
                )}
                {actionsMounted && !hideMessageActions && (
                  <Tooltip label={t('chat.message.editMessage')}>
                    <IconButton bare
                      type="button"
                      className="msg-action w-7 min-h-7 rounded-[var(--r-sm)] inline-flex items-center justify-center text-muted hover:not-disabled:text-ink hover:not-disabled:bg-hover focus-visible:not-disabled:text-ink focus-visible:not-disabled:bg-hover disabled:opacity-[0.45]"
                      onClick={() => onEdit(message)}
                      disabled={busy}
                      aria-label={t('chat.message.editMessage')}
                    >
                      <PencilIcon size={14} />
                    </IconButton>
                  </Tooltip>
                )}
              </div>
            </>
          )}
        </div>
      </div>
      {steers.map(steer => (
        <UserSteerMessage
          key={steer.partIndex}
          text={steer.text}
          contentId={`steer-${steer.partIndex}`}
          taskId={message.task_id}
          cloudMentionFiles={cloudMentionFiles}
          onOpenCloudFile={onOpenCloudFile}
          onOpenUrl={onOpenUrl}
          revealActions={revealActions}
        />
      ))}
      </div>
    )
  }

  const { workParts, visibleParts } = partitionAssistantParts(parts, streaming)
  const showWorkStatus = shouldShowWorkStatus(workParts, streaming)
  const output = readMessageOutput(message, outputTokens)
  const showReplyMetadata = !showWorkStatus && (message.duration_ms != null || output !== null)
  const stopNote = message.status === 'cancelled' ? t('chat.message.stopped')
    : message.stop_reason === 'max_tokens' ? t('transcript.outputLimit')
      : message.stop_reason === 'max_turn_requests' ? t('transcript.requestLimit')
        : message.stop_reason === 'refusal' ? t('transcript.declined') : null
  const showThinking = shouldShowThinking(parts, streaming)
  const activeToolId = latestLiveToolId(parts, streaming)
  const copyableText = streaming ? '' : visibleParts
    .filter((part): part is TextPart => part.type === 'text')
    .map((part) => part.text)
    .join('\n\n')
  const artifacts = fileOutputsFromParts(parts)
  const cloudArtifacts = cloudFilesFromParts(parts, 'cloud.artifact')
  const richOutputFiles = cloudArtifacts.length ? cloudArtifacts : EMPTY_CLOUD_FILES
  const cloudImageArtifacts = cloudArtifacts.filter(file => file.mime_type?.startsWith('image/') || /\.(?:png|jpe?g|gif|webp|svg)$/iu.test(file.filename))
  const changes = streaming ? [] : changeGroups(messageFileEdits(message))
  const changedPaths = changes.flatMap(({ edits }) =>
    edits.flatMap(edit => edit.previousPath ? [edit.path, edit.previousPath] : [edit.path]))
  const visibleArtifacts = withoutChangedFileOutputs(artifacts, changedPaths)
  const partIndexes = new Map<Part, number>()
  parts.forEach((part, index) => partIndexes.set(part, index))
  return (
    <AssistantRichOutputContext
      files={richOutputFiles}
      onOpenFile={onOpenCloudFile}
      renderCitation={renderCitation}
      citations={citations}
    >
      <div className={`msg msg-assistant min-w-0 flex flex-col gap-2 status-${message.status}`} onMouseEnter={() => setActionsReady(true)} onFocusCapture={() => setActionsReady(true)}>
        <div className="msg-body min-w-0 flex flex-col gap-2 text-[14px] leading-[1.6] [overflow-wrap:anywhere]" ref={bodyRef}>
        {showWorkStatus && (
          <WorkDetails
            message={message}
            parts={workParts}
            active={streaming && visibleParts.length === 0}
            thinking={showThinking}
            waiting={waiting}
            output={output}
            onManageModels={onManageModels}
          />
        )}
        {visibleParts.map((part, index) => {
          const originalIndex = partIndexes.get(part) ?? -1
          const key = part.type === 'tool_call' ? `tool:${part.id}` : `${part.type}:${originalIndex}`
          return (
            <PartView
              key={key}
              part={part}
              contentId={`part-${originalIndex}`}
              live={streaming && index === visibleParts.length - 1}
              onManageModels={onManageModels}
              active={
                (part.type === 'tool_call' && part.id === activeToolId) ||
                (part.type === 'thought' && activeToolId == null && index === visibleParts.length - 1)
              }
            />
          )
        })}
        {!streaming && !hideChanges && changes.length > 0 && <MessageChanges files={changes} project={projectPath}
          openable={new Set(artifacts.flatMap(item => item.kind === 'file' && item.reference.path ? [item.reference.path] : []))}
          onOpenFile={onOpenFile && (path => onOpenFile({ path }))} onAddReview={onAddReview}
          onOpenChanges={!viewingRevision && onOpenChanges ? (path, trigger) => onOpenChanges(message.id, path, trigger) : undefined}
          reviewScope={reviewScope} />}
        {visibleArtifacts.length > 0 && (
          <div
            className="message-artifacts w-[min(100%,420px)] grid grid-cols-[minmax(0,1fr)] gap-2"
            aria-label={t('chat.message.filesCreatedChanged')}
          >
            {visibleArtifacts.map(({ key, kind, reference: artifact }) => {
              const name = artifactName(artifact, t('chat.message.artifact'))
              return (
                <ResultFile
                  key={key}
                  name={name}
                  fileName={artifact.path ?? name}
                  onOpen={() => kind === 'artifact' ? onOpenArtifact?.(artifact) : artifact.path && onOpenFile?.({ path: artifact.path })}
                />
              )
            })}
          </div>
        )}
        {cloudImageArtifacts.length > 0 && (
          <div className="message-generated-images" aria-label={t('chat.message.generatedImages')}>
            {cloudImageArtifacts.map(file => <RichOutputResourcePreview key={file.id} file={file} description={file.filename} />)}
          </div>
        )}
        {cloudArtifacts.length > 0 && (
          <div
            className="message-artifacts w-[min(100%,420px)] grid grid-cols-[minmax(0,1fr)] gap-2"
            aria-label={t('chat.message.filesCreatedCloud')}
          >
            {cloudArtifacts.map(file => (
              <ResultFile
                key={file.id}
                name={file.filename}
                fileName={file.filename}
                size={file.size_bytes}
                onOpen={() => onOpenCloudFile?.(file)}
              />
            ))}
          </div>
        )}
        <PlanActivity parts={parts} />
        <RuntimeActivity parts={parts} />
        {message.status === 'error' && !visibleParts.some(part => part.type === 'error') && (
          <FailureNotice onManageModels={onManageModels} />
        )}
        {!streaming && (stopNote || showReplyMetadata || copyableText.length > 0 || extraActions || !hideMessageActions) && (
          <div className="msg-response-footer flex flex-wrap items-center gap-x-2 gap-y-0.5 min-h-7">
            {stopNote && (
              <span className="msg-note inline-flex items-center gap-1.5 text-muted text-[12.5px] leading-4 tabular-nums" role="status">
                <CirclePauseIcon size={14} aria-hidden="true" />{stopNote}
              </span>
            )}
            {showReplyMetadata && (
              <span className="msg-duration inline-flex items-center gap-[5px] text-muted text-xs tabular-nums leading-[14px]">
                {message.duration_ms != null && (
                  <span className="work-timer">
                    <Clock3Icon size={13} aria-hidden="true" />{formatWorkDuration(message.duration_ms, t)}
                  </span>
                )}
                {output && <OutputCount output={output} />}
              </span>
            )}
            {versions.length > 1 && (
              <div className="msg-version-pager inline-flex items-center gap-0.5 text-muted" role="group" aria-label={t('chat.message.versionPager')}>
                <Tooltip label={t('chat.message.previousVersion')}>
                  <IconButton bare
                    type="button"
                    className="msg-version-step w-6 min-h-6 rounded-[var(--r-sm)] inline-flex items-center justify-center text-muted hover:not-disabled:text-ink hover:not-disabled:bg-hover focus-visible:not-disabled:text-ink focus-visible:not-disabled:bg-hover disabled:opacity-[0.35]"
                    onClick={() => selectVersion(versionIndex - 1)}
                    disabled={versionIndex <= 0}
                    aria-label={t('chat.message.previousVersion')}
                  >
                    <ChevronLeftIcon size={14} aria-hidden="true" />
                  </IconButton>
                </Tooltip>
                <span
                  className="msg-version-count min-w-[34px] px-0.5 text-center text-[12px] tabular-nums leading-4 select-none"
                  aria-live="polite"
                  aria-label={t('chat.message.versionPosition', { current: versionIndex + 1, total: versions.length })}
                >
                  {versionIndex + 1} / {versions.length}
                </span>
                <Tooltip label={t('chat.message.nextVersion')}>
                  <IconButton bare
                    type="button"
                    className="msg-version-step w-6 min-h-6 rounded-[var(--r-sm)] inline-flex items-center justify-center text-muted hover:not-disabled:text-ink hover:not-disabled:bg-hover focus-visible:not-disabled:text-ink focus-visible:not-disabled:bg-hover disabled:opacity-[0.35]"
                    onClick={() => selectVersion(versionIndex + 1)}
                    disabled={versionIndex >= versions.length - 1}
                    aria-label={t('chat.message.nextVersion')}
                  >
                    <ChevronRightIcon size={14} aria-hidden="true" />
                  </IconButton>
                </Tooltip>
              </div>
            )}
            {(latest || actionsReady || revealActions || extraActions) && <div className="msg-actions flex items-center flex-wrap gap-0.5 min-h-7 opacity-0 pointer-events-none">
              {copyableText && (
                <CopyAction
                  text={copyableText}
                  label={t('chat.message.copyResponse')}
                  rich={() => assistantMessageClipboard(bodyRef.current)}
                />
              )}
              {!viewingRevision && extraActions}
              {!viewingRevision && onSideChat && copyableText && message.status === 'done' && (
                <Tooltip label={t('conversationActions.askSide')}>
                  <IconButton bare type="button" className="msg-action w-7 min-h-7 rounded-[var(--r-sm)] inline-flex items-center justify-center text-muted hover:not-disabled:text-ink hover:not-disabled:bg-hover focus-visible:not-disabled:text-ink focus-visible:not-disabled:bg-hover disabled:opacity-[0.45]" aria-label={t('conversationActions.askSide')}
                    onClick={() => onSideChat({ messageId: message.id, text: copyableText.slice(0, quoteLimit) })}>
                    <MessageSquarePlus size={14} aria-hidden="true" />
                  </IconButton>
                </Tooltip>
              )}
              {!hideMessageActions && !viewingRevision && message.status === 'cancelled' && (
                <IconButton bare
                  type="button"
                  className="msg-action msg-action-wide inline-flex h-7 items-center justify-center gap-1.5 rounded-[var(--r-sm)] border border-edge bg-elevated px-2.5 text-[12.5px] font-medium text-ink hover:not-disabled:border-[var(--border-strong)] hover:not-disabled:bg-hover focus-visible:not-disabled:border-[var(--border-strong)] focus-visible:not-disabled:bg-hover disabled:opacity-[0.45]"
                  onClick={onContinue}
                  disabled={busy || !latest}
                  aria-label={t('chat.message.continueResponse')}
                >
                  <PlayIcon size={13} aria-hidden="true" />
                  <span>{t('chat.message.continue')}</span>
                </IconButton>
              )}
              {!hideMessageActions && latest && (
                <Tooltip label={t('chat.message.retryResponse')}>
                  <IconButton bare
                    type="button"
                    className="msg-action w-7 min-h-7 rounded-[var(--r-sm)] inline-flex items-center justify-center text-muted hover:not-disabled:text-ink hover:not-disabled:bg-hover focus-visible:not-disabled:text-ink focus-visible:not-disabled:bg-hover disabled:opacity-[0.45]"
                    onClick={() => onRetry(message)}
                    disabled={busy || !latest}
                    aria-label={t('chat.message.retryResponse')}
                  >
                    <RotateCwIcon size={14} />
                  </IconButton>
                </Tooltip>
              )}
            </div>}
          </div>
        )}
        </div>
      </div>
    </AssistantRichOutputContext>
  )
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
      className={`inline-editor w-full self-end flex flex-col gap-2 p-3 rounded-[var(--r-md)] bg-bubble shadow-[0_0_0_1px_var(--border)]${dragging ? ' dragging' : ''}${submitting ? ' is-submitting' : ''}`}
      aria-busy={submitting}
      onDragOver={(event) => {
        event.preventDefault()
        if (!dragging) setDragging(true)
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={onDrop}
    >
      {attachments.length > 0 && (
        <div className={ATTACHMENTS_CLASS}>
          {attachments.map((attachment) => (
            <div
              key={attachment.id}
              className={`${ATTACH_CLASS} ${attachment.type === 'file' ? ATTACH_FILE_CLASS : ATTACH_IMAGE_CLASS} attach-${attachment.type}`}
            >
              {attachment.type === 'image' ? (
                <img
                  className="w-full h-full rounded-[inherit] object-cover block"
                  src={`data:${attachment.mime_type};base64,${attachment.data}`}
                  alt={attachment.name}
                />
              ) : (
                <>
                  <PreviewFileIcon name={attachment.name} />
                  <span className={ATTACH_NAME_CLASS}>{attachment.name}</span>
                </>
              )}
              <IconButton bare
                type="button"
                className={ATTACH_REMOVE_CLASS}
                aria-label={t('chat.composer.removeAttachment', {
                  name: attachment.name,
                })}
                onClick={() =>
                  setAttachments((current) =>
                    current.filter((candidate) => candidate.id !== attachment.id),
                  )
                }
              >
                <XIcon size={13} />
              </IconButton>
            </div>
          ))}
        </div>
      )}
      {notice && (
        <div className={ATTACHMENT_NOTICE_CLASS} role="status">
          <TriangleAlertIcon size={13} />
          <span className="flex-1">{notice}</span>
          <IconButton size="small"
            type="button"
            onClick={() => setNotice(null)}
            aria-label={t('chat.composer.dismissNotice')}
          >
            <XIcon size={12} />
          </IconButton>
        </div>
      )}
      <Textarea
        className="w-full min-h-[72px] max-h-[260px] p-0 border-0 outline-0 bg-transparent resize-none field-sizing-content leading-[1.5] select-text"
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
      <div className="inline-editor-footer flex flex-wrap items-center gap-2 min-h-8 justify-between">
        <IconButton bare
          type="button"
          className="inline-editor-add w-[30px] h-[30px] inline-flex items-center justify-center rounded-[var(--r-sm)] text-muted hover:not-disabled:text-ink hover:not-disabled:bg-hover disabled:opacity-[0.45]"
          onClick={() => void pickFiles()}
          disabled={submitting}
          aria-label={t('chat.composer.addFilesAria')}
        >
          <PlusIcon size={16} />
        </IconButton>
        <div className="inline-editor-actions flex flex-wrap items-center gap-2 ml-auto">
          <Button bare
            type="button"
            className="inline-editor-button min-h-8 px-3 py-[5px] rounded-[var(--r-sm)] border border-[var(--border-strong)] text-ink text-[13px] font-medium hover:not-disabled:bg-hover disabled:opacity-[0.45]"
            onClick={onCancel}
            disabled={submitting}
          >
            {t('chat.message.cancel')}
          </Button>
          <IconButton bare
            type="button"
            className="inline-editor-button inline-editor-submit min-h-8 px-3 py-[5px] rounded-[var(--r-sm)] border border-[var(--border-strong)] border-accent bg-accent text-accent-fg text-[13px] font-medium min-w-[58px] hover:not-disabled:bg-[color-mix(in_srgb,var(--accent)_88%,transparent)] disabled:opacity-[0.45]"
            onClick={() => void submit()}
            disabled={!hasContent || submitting}
          >
            <span>{t('chat.message.send')}</span>
          </IconButton>
        </div>
      </div>
    </div>
  )
}

function CopyAction({ text, label, rich }: {
  text: string
  label: string
  rich?: () => { html: string; text: string } | null
}) {
  const { t } = useTranslation()
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  useEffect(() => {
    if (state === 'idle') return
    const timer = window.setTimeout(() => setState('idle'), 1_600)
    return () => window.clearTimeout(timer)
  }, [state])
  const copy = async () => {
    try {
      const payload = rich?.()
      if (!payload || !await writeProseClipboard(payload)) await navigator.clipboard.writeText(text)
      setState('copied')
    } catch {
      setState('failed')
    }
  }
  const status = state === 'copied' ? t('chat.message.copied') : state === 'failed' ? t('chat.message.failed') : label
  return (
    <Tooltip label={status}>
      <Button bare
        type="button"
        className="msg-action w-7 min-h-7 rounded-[var(--r-sm)] inline-flex items-center justify-center text-muted hover:not-disabled:text-ink hover:not-disabled:bg-hover focus-visible:not-disabled:text-ink focus-visible:not-disabled:bg-hover disabled:opacity-[0.45]"
        data-copy={state}
        onClick={() => void copy()}
        aria-label={status}
      >
        {state === 'copied' ? <CheckIcon size={16} /> : state === 'failed' ? <TriangleAlertIcon size={16} /> : <CopyIcon size={14} />}
      </Button>
    </Tooltip>
  )
}

function PartView({ part, live, active, contentId, onManageModels }: {
  part: Part
  live: boolean
  active: boolean
  contentId: string
  onManageModels?: () => void
}) {
  const { t } = useTranslation()
  switch (part.type) {
    case 'text':
      return <StreamingMarkdown text={part.text} live={live} contentId={contentId} prose />
    case 'thought':
      return <WorkStatus part={part} active={live && active} contentId={contentId} />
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
      return <FailureNotice message={part.message} onManageModels={onManageModels} />
    case 'event':
      return null
    case 'image':
    case 'file':
      // Attachments belong to user messages; nothing to show on an assistant turn.
      return null
  }
}

const MarkdownFragment = memo(function MarkdownFragment({ text, partial = false }: { text: string; partial?: boolean }) {
  const citations = useKnowledgeCitations()
  const remarkPlugins = useMemo(
    () => citations.length ? [remarkGfm, knowledgeCitationRemarkPlugin(citations)] : MARKDOWN_REMARK_PLUGINS,
    [citations],
  )
  if (!text) return null
  return (
    <Markdown
      urlTransform={markdownUrlTransform}
      remarkPlugins={remarkPlugins}
      components={partial ? partialMarkdown : markdownComponents}
    >
      {text}
    </Markdown>
  )
})

const MarkdownContent = memo(function MarkdownContent({ text, live, contentId, prose = false }: {
  text: string
  live: boolean
  contentId?: string
  prose?: boolean
}) {
  return (
    <div
      className={`${MESSAGE_PROSE}${live ? ' md-live' : ''}`}
      data-quote-content={contentId}
      data-assistant-prose={prose ? '' : undefined}
    >
      <MarkdownFragment text={text} />
    </div>
  )
})

/** Smooth bursty deltas and keep completed Markdown blocks out of the hot render region. */
export function StreamingMarkdown({ text, live, contentId, prose = false }: {
  text: string
  live: boolean
  contentId?: string
  prose?: boolean
}) {
  const initialText = initialStreamingText(text, live)
  const [frameText, setFrameText] = useState(initialText)
  const latestText = useRef(text)
  const renderedText = useRef(initialText)
  const frame = useRef<number | null>(null)

  useLayoutEffect(() => {
    latestText.current = text
    if (!live || window.matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden) {
      cancelStreamingFrame(frame, cancelAnimationFrame)
      renderedText.current = text
      setFrameText(text)
      return
    }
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

  if (!live) return <MarkdownContent text={text} live={false} contentId={contentId} prose={prose} />
  const { stable, tail } = splitStableStreamingText(frameText)
  return (
    <div className={`${MESSAGE_PROSE} md-live`} data-quote-content={contentId} data-assistant-prose={prose ? '' : undefined}>
      <MarkdownFragment text={stable} />
      <MarkdownFragment text={tail} partial />
    </div>
  )
}

function ThinkingOrb() {
  return (
    <picture className="thinking-orb" aria-hidden="true">
      <source media="(prefers-reduced-motion: reduce)" srcSet={thinkingStill} />
      <img src={thinkingOrb} alt="" width={24} height={24} decoding="async" />
    </picture>
  )
}

const WorkStatus = memo(function WorkStatus({
  part,
  active,
  contentId,
}: {
  part: Extract<Part, { type: 'thought' }>
  active: boolean
  contentId?: string
}) {
  if (!part.text.trim()) return null
  return (
    <div
      className={`work-details-status ${MARKDOWN_PROSE}`}
      data-quote-content={contentId}
      role={active ? 'status' : undefined}
      aria-live={active ? 'polite' : undefined}
    >
      <Markdown urlTransform={markdownUrlTransform} remarkPlugins={MARKDOWN_REMARK_PLUGINS} components={markdownComponents}>
        {part.text}
      </Markdown>
    </div>
  )
})

/** Tool output is shown verbatim in a monospace box; a wrapping code fence is noise. */
function unfence(text: string): string {
  const m = /^```[^\n]*\n([\s\S]*?)\n?```\s*$/.exec(text.trim())
  return m ? m[1] : text
}

function ToolIcon({ part, size = 14 }: { part: ToolPart; size?: number }) {
  const kind = toolActivityKind(part)
  const Icon =
    kind === 'compaction'
      ? ListCollapseIcon
      : kind === 'execute'
      ? SquareTerminalIcon
      : kind === 'search'
        ? SearchIcon
        : kind === 'view'
          ? ImageIcon
          : kind === 'read'
            ? BookOpenIcon
            : kind === 'edit'
              ? PencilIcon
              : kind === 'load'
                ? WrenchIcon
                : FileIcon
  return <Icon size={size} className="tool-icon" />
}

const ToolCall = memo(function ToolCall({ part }: { part: ToolPart }) {
  const { t } = useTranslation()
  const viewMode = useContext(TranscriptViewContext)
  const [openOverride, setOpenOverride] = useState<boolean | null>(null)
  if (isContextCompaction(part)) {
    const active = part.status === 'pending' || part.status === 'in_progress'
    return <CompactionActivity active={active} label={contextCompactionLabel(part, t)} />
  }
  const label = toolStepSummary(part, t)
  const command = toolStepCommand(part)
  const output = unfence(storedToolOutputText(part))
  const richContent = toolRichContent(part)
  const hasRichContent =
    richContent.texts.length +
      richContent.images.length +
      richContent.audio.length +
      richContent.resources.length >
    0
  const open = openOverride ?? (viewMode === 'verbose' || hasRichContent)
  const expandable = Boolean(output) || hasRichContent || command !== null
  const statusForAria =
    part.status === 'pending'
      ? t('chat.message.toolStatus.pending')
      : part.status === 'in_progress'
        ? t('chat.message.toolStatus.inProgress')
        : part.status === 'completed'
          ? t('chat.message.toolStatus.completed')
          : part.status === 'failed'
            ? t('chat.message.toolStatus.failed')
            : part.status === 'cancelled'
              ? t('chat.message.toolStatus.cancelled')
              : t('chat.message.toolStatus.unknown')
  const traceStatus =
    part.status === 'failed'
      ? 'error'
      : part.status === 'pending'
        ? 'pending'
        : part.status === 'in_progress'
          ? 'running'
          : undefined
  const statusLabel = part.status === 'failed'
    ? t('chat.message.failed')
    : part.status === 'cancelled'
      ? t('chat.message.toolStatus.cancelled')
      : part.status === 'pending' || part.status === 'in_progress'
        ? statusForAria
        : null
  const line = (
    <>
      <TraceIcon className="tool-icon"><ToolIcon part={part} /></TraceIcon>
      <TraceTitle className="tool-title">{label}</TraceTitle>
      {statusLabel ? <span className="tool-status-label">{statusLabel}</span> : null}
    </>
  )
  const outputs = open && (
    <>
      {command !== null && (
        <CodeBlock size="sm" className="tool-code-block rounded-[var(--r-sm)]">
          <CodeBlockContent className="tool-command px-3 py-2.5 pe-10 text-[12px] leading-[19px]">{command}</CodeBlockContent>
          <CodeBlockActions>
            <CodeBlockCopyButton value={command} copyLabel={t('chat.message.copyOutput')} copiedLabel={t('markdown.copied')} />
          </CodeBlockActions>
        </CodeBlock>
      )}
      {output && (
        <CodeBlock size="sm" className="tool-code-block rounded-[var(--r-sm)]">
          <CodeBlockContent wrap className="tool-output px-3 py-2.5 pe-10 text-[12px] leading-[19px]">{output}</CodeBlockContent>
          <CodeBlockActions>
            <CodeBlockCopyButton value={output} copyLabel={t('chat.message.copyOutput')} copiedLabel={t('markdown.copied')} />
          </CodeBlockActions>
        </CodeBlock>
      )}
      {!output && richContent.texts.map((text, index) => (
        <CodeBlock size="sm" key={`text-${index}`} className="tool-code-block rounded-[var(--r-sm)]">
          <CodeBlockContent wrap className="tool-output px-3 py-2.5 pe-10 text-[12px] leading-[19px]">{text}</CodeBlockContent>
          <CodeBlockActions>
            <CodeBlockCopyButton value={text} copyLabel={t('chat.message.copyOutput')} copiedLabel={t('markdown.copied')} />
          </CodeBlockActions>
        </CodeBlock>
      ))}
    </>
  )
  return (
    <div className={`tool tool-${part.status}`}>
      {expandable ? (
        <TraceCollapsible open={open} onOpenChange={(next) => setOpenOverride(next)}>
          <TraceCollapsibleTrigger
            type="button"
            className="tool-row"
            aria-expanded={open}
            aria-label={`${label}: ${statusForAria}${t('chat.message.viewOutput')}`}
          >
            <TraceLine status={traceStatus}>{line}</TraceLine>
          </TraceCollapsibleTrigger>
          <TraceCollapsibleContent className="tool-details">
            {outputs}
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
                {richContent.resources.map((resource) => {
                  const href = browserUrl(resource.uri)
                  return href ? (
                    <a href={href} target="_blank" rel="noreferrer" key={resource.uri}>
                      <PreviewFileIcon name={resource.name} size={14} />
                      <span>{resource.name}</span>
                    </a>
                  ) : (
                    <span key={resource.uri}>
                      <PreviewFileIcon name={resource.name} size={14} />
                      <span>{resource.name}</span>
                    </span>
                  )
                })}
              </div>
            )}
          </TraceCollapsibleContent>
        </TraceCollapsible>
      ) : (
        <TraceLine className="tool-row" status={traceStatus}>{line}</TraceLine>
      )}
    </div>
  )
})

function ActivityRow({ activity, active }: { activity: WorkActivity; active: boolean }) {
  const { t } = useTranslation()
  const viewMode = useContext(TranscriptViewContext)
  const [openOverride, setOpenOverride] = useState<boolean | null>(null)
  const open = openOverride ?? viewMode === 'verbose'
  const failed = activity.tools.filter((tool) => tool.status === 'failed').length
  const compaction = activity.kind === 'compaction'
  if (compaction) {
    const label = contextCompactionLabel(activity.tools[0], t)
    return <CompactionActivity active={active} label={label} />
  }
  const label = active
    ? liveActivityLabel(activity.tools, latestActiveToolId(activity.tools), t)
    : activity.label
  return (
    <TraceCollapsible
      className={`tool-activity${active ? ' is-active' : ''}${failed ? ' has-failure' : ''}`}
      open={open}
      onOpenChange={(next) => setOpenOverride(next)}
    >
      <TraceCollapsibleTrigger
        type="button"
        className="tool-activity-row"
        aria-expanded={open}
      >
        <TraceLine status={active ? 'running' : failed ? 'error' : undefined}>
          <TraceIcon className={active ? 'tool-icon text-[var(--brand)]' : 'tool-icon'}>
            <ToolIcon part={activity.tools[0]} size={15} />
          </TraceIcon>
          <TraceTitle className="tool-activity-title">{label}</TraceTitle>
          {failed > 0 && (
            <span className="tool-status-label">
              {t('chat.message.failedCount', { count: failed })}
            </span>
          )}
        </TraceLine>
      </TraceCollapsibleTrigger>
      <TraceCollapsibleContent className="tool-activity-details">
        {activity.tools.map((tool) => (
          <ToolCall key={tool.id} part={tool} />
        ))}
      </TraceCollapsibleContent>
    </TraceCollapsible>
  )
}

function Disclosure({
  open,
  className,
  children,
}: {
  open: boolean
  className: string
  children: ReactNode
}) {
  // Defer heavy tool output until it is first requested. Preserve nested disclosure
  // choices across subsequent collapses without measuring or animating heights.
  const [visited, setVisited] = useState(open)
  if (open && !visited) setVisited(true)
  if (!visited) return null
  return <div hidden={!open} className={className}>{children}</div>
}

function elapsedSince(createdAt: string): number {
  const startedAt = Date.parse(createdAt)
  return Number.isFinite(startedAt) ? Math.max(0, Date.now() - startedAt) : 0
}

function SpringNumber({ value, format }: { value: number; format: (value: number) => string }) {
  const initial = useRef(value)
  const spring = useSpring(initial.current, { visualDuration: 0.28, bounce: 0 })
  useEffect(() => {
    spring.set(value)
  }, [spring, value])
  const text = useTransform(spring, current => format(Math.round(current)))
  return <motion.bdi aria-hidden="true">{text}</motion.bdi>
}

function OutputCount({ output }: { output: MessageOutput }) {
  const { t, i18n } = useTranslation()
  const formats = useMemo(() => ({
    compact: new Intl.NumberFormat(i18n.language, { notation: 'compact', maximumFractionDigits: 1 }),
    exact: new Intl.NumberFormat(i18n.language),
  }), [i18n.language])
  const [shortLabel, exactLabel] = output.kind === 'tokens'
    ? ['chat.work.outputTokens', 'chat.work.outputTokensExact']
    : output.kind === 'thinking'
      ? ['chat.work.thinkingTokens', 'chat.work.thinkingTokensExact']
      : ['chat.work.receivedCharacters', 'chat.work.receivedCharactersExact']
  const format = useCallback((amount: number) => t(shortLabel, {
    amount: formats.compact.format(amount),
  }), [formats, shortLabel, t])
  const exact = t(exactLabel, {
    amount: formats.exact.format(output.count),
  })
  const count = typeof output.count === 'bigint' ? Number(output.count) : output.count
  return (
    <span className="msg-output-count flex-none inline-flex items-center gap-[3px] text-muted text-xs tabular-nums whitespace-nowrap">
      <span className="sr-only">{exact}</span>
      {output.kind === 'tokens' && <ArrowDownIcon size={12} aria-hidden="true" />}
      <SpringNumber key={output.kind} value={count} format={format} />
    </span>
  )
}

function WorkDetails({
  message,
  parts,
  active,
  thinking,
  waiting,
  output,
  onManageModels,
}: {
  message: Message
  parts: Part[]
  active: boolean
  thinking: boolean
  waiting?: boolean
  output: MessageOutput | null
  onManageModels?: () => void
}) {
  const { t } = useTranslation()
  const viewMode = useContext(TranscriptViewContext)
  const includeThoughts = viewMode !== 'normal'
  const streaming = message.status === 'streaming'
  const [liveDuration, setLiveDuration] = useState(() => elapsedSince(message.created_at))
  const [openOverride, setOpenOverride] = useState<boolean | null>(null)
  // Normal view starts collapsed; Thinking and Verbose views open work by default.
  // Any manual toggle overrides the view default for the rest of this turn.
  const open = openOverride ?? viewMode !== 'normal'

  useEffect(() => {
    if (!streaming) return
    const update = () => setLiveDuration(elapsedSince(message.created_at))
    update()
    const timer = window.setInterval(update, 1000)
    return () => window.clearInterval(timer)
  }, [message.created_at, streaming])

  const duration = streaming ? liveDuration : message.duration_ms
  const hasTimeline = useMemo(() => parts.some((part) =>
    part.type === 'tool_call' || part.type === 'text' || part.type === 'error' ||
    (includeThoughts && part.type === 'thought' && Boolean(part.text.trim())),
  ), [parts, includeThoughts])
  // Collapsed turns never build group labels or timeline rows on mount.
  const timeline = useMemo(
    () => open ? buildWorkTimeline(parts, t, { includeThoughts }) : EMPTY_TIMELINE,
    [open, parts, t, includeThoughts],
  )
  const activeToolId = latestLiveToolId(parts, active && !waiting)
  const liveReasoning = latestLiveReasoning(parts, active && !waiting)
  const reasoningPreview = liveReasoning && !open ? latestReasoningLine(liveReasoning.text) : ''
  const failed = useMemo(
    () => parts.filter(part => part.type === 'tool_call' && part.status === 'failed').length,
    [parts],
  )
  const summary = !streaming ? summarizeWorkDetails(duration, false, t)
    : waiting ? t('transcript.waiting')
      : thinking || liveReasoning || output?.kind === 'thinking' ? t('chat.message.thinking')
        : active ? t('chat.work.working') : t('transcript.responding')
  const title = (
    <>
      {streaming && !waiting ? <ThinkingOrb />
        : waiting ? <CirclePauseIcon size={16} aria-hidden="true" /> : null}
      <span role={!hasTimeline && streaming ? 'status' : undefined} className={streaming && !waiting ? 'shimmer' : undefined}>{summary}</span>
      {reasoningPreview && <span className="work-details-preview">{reasoningPreview}</span>}
      {streaming && <span className="work-timer" aria-hidden="true">{formatWorkDuration(liveDuration, t)}</span>}
      {output && <OutputCount output={output} />}
      {!open && failed > 0 && (
        <span className="tool-status-label">{t('chat.message.failedCount', { count: failed })}</span>
      )}
    </>
  )

  if (!hasTimeline && !liveReasoning) {
    return (
      <div className="work-details work-details-static">
        <div className="work-details-summary">{title}</div>
      </div>
    )
  }

  return (
    <div className={'work-details' + (open ? ' is-open' : '')}>
      <IconButton bare
        type="button"
        className="work-details-toggle"
        onClick={() => setOpenOverride(!open)}
        aria-expanded={open}
      >
        {title}
        <ChevronRightIcon size={14} className="work-details-caret" />
      </IconButton>
      <Disclosure open={open} className="work-details-body">
        {timeline.map((entry) => {
          if (entry.type === 'activity') {
            return (
              <ActivityRow
                key={`activity:${entry.activity.tools[0].id}`}
                activity={entry.activity}
                active={entry.activity.tools.some((tool) => tool.id === activeToolId)}
              />
            )
          }
          if (entry.type === 'thought') {
            return (
              <div key={`thought:${entry.partIndex}`} className="work-details-thought flex min-w-0 flex-col gap-0.5 py-1" data-quote-content={`part-${entry.partIndex}:thought`}>
                <span className="inline-flex items-center gap-1 text-[11px] font-medium text-subtle">
                  <Brain size={12} aria-hidden="true" />
                  {t('transcriptView.thoughtLabel')}
                </span>
                <WorkStatus part={entry.part} active={false} />
              </div>
            )
          }
          const part = entry.part
          if (part.type === 'error') {
            return <FailureNotice key={`error:${entry.partIndex}`} message={part.message} onManageModels={onManageModels} />
          }
          const content = part.text
          if (!content) return null
          return (
            <div key={`${part.type}:${entry.partIndex}`} className={`work-details-narrative ${NARRATIVE_PROSE}`}
              data-quote-content={`part-${entry.partIndex}:work`}>
              <MarkdownFragment text={content} partial={active && entry.partIndex === parts.length - 1} />
            </div>
          )
        })}
        {liveReasoning && <WorkStatus part={liveReasoning} active />}
      </Disclosure>
    </div>
  )
}
