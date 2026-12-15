import { memo, useEffect, useId, useLayoutEffect, useRef, useState, type ClipboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Bot, Settings2 } from 'lucide-react'
import { magpieFailureSchema } from '../../shared/model-providers'
import type {
  Agent,
  AgentConfigOption,
  AgentId,
  AgentStatus,
  Attachment,
  AvailableCommand,
  Project,
} from '../../shared/protocol'
import {
  draftsFromFiles,
  draftsFromPaths,
  mergeDrafts,
  toAttachment,
  type AttachmentDraft,
} from './attachmentDrafts'
import { Menu, type MenuEntry } from './Menu'
import { ModelPicker } from './ModelPicker'
import { blocksImageInput, localRuntimeError } from './modelPresentation'
import { ProjectPicker } from './ProjectPicker'
import { TaskSuggestions } from './TaskWelcome'
import { useWorkspaceMode } from './WorkspaceMode'
import { TaskLocationPicker } from './ExecutionModeSwitch'
import { appendSuggestion } from './taskStart'
import { appendRevisionRequest } from './previewRevision'
import { combineDraftText } from './taskDrafts'
import { useDraftStorage } from './useDraftStorage'
import {
  ArrowUp as IconArrowUp, Ellipsis as IconMore, Eye, File as IconFile, Hand as IconHand, Pencil, SlidersHorizontal,
  Lightbulb as IconBulb, Paperclip as IconPaperclip, Plus as IconPlus, ShieldCheck as IconShield,
  Square as IconStop, TriangleAlert as IconWarning, Wrench as IconTools, X as IconClose,
} from 'lucide-react'
import {
  filterCommands,
  hasCommandQuery,
  insertedCommand,
} from './commandPresentation'
import {
  composerCanSend,
  composerShortcut,
  usePendingAttachments,
  useComposerDrop,
  useComposerSubmission,
} from './useComposer'
import './composerFeedback.css'

const ImageThumbnail = memo(function ImageThumbnail({ image }: {
  image: Extract<AttachmentDraft, { type: 'image' }>
}) {
  return <img src={`data:${image.mime_type};base64,${image.data}`} alt={image.name} width={64} height={64} />
})

type SelectOption = Extract<AgentConfigOption, { type: 'select' }>

// Native modes may provide only the protocol value, without an optional kind.
function highAccess(kind: string | undefined) {
  return kind === 'full_access' || kind === 'full-access' || kind === 'bypassPermissions'
}

function modeIcon(kind: string | undefined, size = 15) {
  if (highAccess(kind)) return <IconWarning size={size} className="pill-warn" />
  switch (kind) {
    case 'provider-default':
      return <SlidersHorizontal size={size} />
    case 'read-only':
      return <Eye size={size} />
    case 'acceptEdits':
      return <Pencil size={size} />
    case 'plan':
      return <IconBulb size={size} />
    case 'auto_review':
      return <IconShield size={size} />
    default:
      return <IconHand size={size} />
  }
}

export interface LocalComposerDraft {
  agent?: AgentId
  text: string
  attachments: AttachmentDraft[]
  missingFiles?: string[]
}

interface Props {
  savedDraft?: LocalComposerDraft
  onRememberDraft?: (update: (previous: LocalComposerDraft) => LocalComposerDraft) => void
  /** The chat has no messages yet: the project can still be changed. */
  draft: boolean
  /** A chat (task) exists to attach sessions to. */
  hasChat: boolean
  projects: Project[]
  draftProjectId: string | null
  onChooseProject: (id: string | null) => void
  onAddProject: () => void
  agents: Agent[]
  agent: AgentId | null
  preferredName?: string
  draftAgent?: AgentId
  onChooseAgent: (id: AgentId) => void
  draftStorageKey: string | null
  onPrepare: () => void
  onBrowseKnowledge: () => void
  onManageModels: () => void
  onManageAgents: () => void
  onSetupAgent: (id: AgentId) => void
  onChooseCloud: (text: string) => void
  canSteer: boolean
  incomingDraft: { text: string; revision?: boolean } | null
  onReceiveDraft: () => void
  /** Session options per agent for this task; null until that session reports them. */
  optionsByAgent: Partial<Record<AgentId, AgentConfigOption[] | null>>
  statusByAgent: Partial<Record<AgentId, AgentStatus | null>>
  settingConfig: string | null
  onSetConfig: (agent: AgentId, configId: string, value: string | boolean) => void
  commands: AvailableCommand[]
  streaming: boolean
  cancelling: boolean
  onSend: (text: string, attachments: Attachment[], steering: boolean) => Promise<boolean>
  onCancel: () => void
}

export function Composer({
  draft,
  draftStorageKey,
  onPrepare,
  onChooseCloud,
  onBrowseKnowledge,
  onManageModels,
  onManageAgents,
  onSetupAgent,
  canSteer,
  savedDraft,
  onRememberDraft,
  hasChat,
  projects,
  draftProjectId,
  onChooseProject,
  onAddProject,
  agents,
  agent,
  preferredName,
  draftAgent,
  onChooseAgent,
  incomingDraft,
  onReceiveDraft,
  optionsByAgent,
  statusByAgent,
  settingConfig,
  onSetConfig,
  commands,
  streaming,
  cancelling,
  onSend,
  onCancel,
}: Props) {
  const { t } = useTranslation()
  const code = useWorkspaceMode() === 'code'
  const [text, setText] = useState(() => savedDraft?.text ?? '')
  const options = agent ? (optionsByAgent[agent] ?? null) : null
  const status = agent ? (statusByAgent[agent] ?? null) : null
  const set = (configId: string, value: string | boolean) => {
    if (agent) onSetConfig(agent, configId, value)
  }
  const [{ attachments, attachmentNotice }, setFiles] = useState(() => ({
    attachments: savedDraft?.attachments ?? [],
    attachmentNotice: savedDraft?.missingFiles?.length
      ? t('start.reselect', { files: savedDraft.missingFiles.join(', ') }) : null,
  }))
  const { pending: preparing, track } = usePendingAttachments()
  useDraftStorage(draftStorageKey, text, attachments, draftProjectId, draftAgent)
  const [commandOpen, setCommandOpen] = useState(false)
  const [commandIndex, setCommandIndex] = useState(0)
  const commandListId = useId()
  const selectedCommand = useRef<HTMLButtonElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    onRememberDraft?.(() => ({ text, attachments, agent: draftAgent }))
  }, [attachments, onRememberDraft, text, draftAgent])

  useEffect(() => {
    if (!incomingDraft || (!draft && !incomingDraft.revision)) return
    setText(previous => incomingDraft.revision
      ? appendRevisionRequest(previous, incomingDraft.text)
      : combineDraftText(previous, incomingDraft.text))
    onReceiveDraft()
    textareaRef.current?.focus()
  }, [draft, incomingDraft, onReceiveDraft])

  const showCommands = commands.length > 0 && commandOpen
  const visibleCommands = showCommands ? filterCommands(commands, hasCommandQuery(text) ? text : '') : []
  const activeIndex = Math.min(commandIndex, visibleCommands.length - 1)
  useLayoutEffect(() => {
    selectedCommand.current?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, showCommands])

  const chooseCommand = (command: AvailableCommand) => {
    const inserted = insertedCommand(command)
    setText(previous => !previous || hasCommandQuery(previous)
      ? inserted : inserted.trimEnd() + ' ' + previous)
    setCommandOpen(false)
    textareaRef.current?.focus({ preventScroll: true })
  }

  const agentInfo = agents.find((a) => a.id === agent) ?? null
  const noAgent = !agentInfo?.available
  const needsChat = !hasChat
  const hasContent = text.trim().length > 0 || attachments.length > 0
  const select = (category: string): SelectOption | undefined =>
    options?.find((o): o is SelectOption => o.type === 'select' && o.category === category)
  const imageErrorId = useId()
  const imageBlocked = blocksImageInput(agent, select('model'), attachments)
  const accountPending = (agent === 'dsh' || agent === 'pi') && (status?.state !== 'ready' || !select('model'))
  const gatewayError = agent === 'codex' && status?.state === 'exited' &&
    magpieFailureSchema.safeParse(status.detail).success ? status.detail : null
  const unavailable = noAgent || accountPending || !!gatewayError || needsChat || settingConfig !== null || imageBlocked ||
    (streaming && (!canSteer || attachments.length > 0))
  const submissionEnabled = !unavailable && hasContent && !preparing

  const failedToAttach = () => {
    setFiles(previous => ({ ...previous, attachmentNotice: t('start.pickFailed') }))
  }

  const appendFiles = (incoming: AttachmentDraft[], notices: string[] = []) => {
    setFiles(previous => {
      // A previous batch can resolve, or a chip can be removed, while an image is decoding.
      const merged = mergeDrafts(previous.attachments, incoming)
      const warnings = [...notices, ...merged.duplicateNames.map(name => t('chat.composer.duplicateAttached', { name }))]
      return { attachments: merged.drafts, attachmentNotice: warnings.length ? warnings.join(' · ') : null }
    })
  }
  const addFiles = (files: Iterable<File>) => {
    void track(async () => {
      const { drafts, notices } = await draftsFromFiles(files, t)
      appendFiles(drafts, notices)
    }).catch(failedToAttach)
  }
  const pickFiles = (suggestion?: string) => {
    void track(async () => {
      const paths = await window.linksense.pickFiles()
      if (paths.length === 0) return
      if (suggestion) setText(previous => appendSuggestion(previous, suggestion))
      appendFiles(draftsFromPaths(paths))
      textareaRef.current?.focus({ preventScroll: true })
    }).catch(failedToAttach)
  }
  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const files = [...e.clipboardData.files]
    if (files.length === 0) return
    e.preventDefault()
    addFiles(files)
  }

  const { submitting, submit: submitDraft } = useComposerSubmission({
    enabled: submissionEnabled,
    onSend: async () => {
      const draftText = text
      const draftAttachments = attachments
      setText('')
      setCommandOpen(false)
      setFiles({ attachments: [], attachmentNotice: null })
      const sent = await onSend(
        draftText.trim(),
        draftAttachments.map(toAttachment),
        streaming,
      )
      if (!sent) {
        // A send can fail after the user has moved to a different task.
        onRememberDraft?.(previous => ({
          ...previous,
          text: combineDraftText(draftText, previous.text),
          attachments: mergeDrafts(previous.attachments, draftAttachments).drafts,
        }))
        setText(current => combineDraftText(draftText, current))
        setFiles(current => ({
          ...current, attachments: mergeDrafts(current.attachments, draftAttachments).drafts,
        }))
      }
      return sent
    },
  })
  const { dragging, dragHandlers } = useComposerDrop({
    disabled: noAgent,
    onFiles: addFiles,
  })
  const canSend = composerCanSend({
    unavailable,
    busy: false,
    submitting,
    uploading: preparing,
    hasContent,
  })
  const submit = () => {
    if (!canSend) return
    textareaRef.current?.focus({ preventScroll: true })
    void submitDraft()
  }

  const placeholder = streaming && canSteer ? t('cloud.resources.steerPlaceholder')
    : code && draft ? t('workspace.placeholder') : t('chat.composer.placeholder')

  // Permissions sit on the left. Model and effort share a picker on the right.
  // Values go back to the agent untouched.
  const modeOpt = select('mode')
  const rest = (options ?? []).filter(
    (o) =>
      o !== modeOpt &&
      o.category !== 'model' &&
      o.category !== 'thought_level' &&
      o.category !== 'collaboration_mode' &&
      !(o.category === 'model_config' && /fast/i.test(`${o.id} ${o.name}`)) &&
      o.type !== 'unknown',
  )

  const current = (o: SelectOption) => o.options.find((v) => v.value === o.current_value)
  const optionLabel = (option: SelectOption, value: string, name: string) => {
    if (option.category !== 'mode') return name
    return t(`start.permissions.${value}`, { defaultValue: name })
  }
  const currentName = (option: SelectOption) =>
    optionLabel(option, option.current_value, current(option)?.name ?? option.current_value)

  const selectEntries = (o: SelectOption, icons = false): MenuEntry[] => {
    const entries: MenuEntry[] = []
    let group: string | undefined
    for (const v of o.options) {
      if (v.group !== undefined && v.group !== group) {
        group = v.group
        entries.push({ section: group })
      }
      entries.push({
        id: o.id + ':' + v.value,
        label: optionLabel(o, v.value, v.name),
        description: v.description,
        icon: icons ? modeIcon(v.kind ?? v.value, 15) : undefined,
        checked: v.value === o.current_value,
        disabled: v.disabled,
        onSelect: v.value === o.current_value ? undefined : () => set(o.id, v.value),
      })
    }
    return entries
  }

  const restEntries: MenuEntry[] = rest.flatMap((o): MenuEntry[] => {
    if (o.type === 'select') return [{ section: o.name }, ...selectEntries(o)]
    if (o.type === 'boolean')
      return [
        { section: o.name },
        {
          id: `${o.id}:on`,
          label: t('chat.composer.on'),
          checked: o.current_value,
          onSelect: () => set(o.id, true),
        },
        {
          id: `${o.id}:off`,
          label: t('chat.composer.off'),
          checked: !o.current_value,
          onSelect: () => set(o.id, false),
        },
      ]
    return []
  })

  const hint =
    gatewayError ? localRuntimeError(gatewayError, t) :
    noAgent && preferredName ? t('chat.model.unavailableAgent', { name: preferredName }) :
    agent === 'pi' && (status?.state === 'exited' || (status?.state === 'ready' && !select('model')))
      ? t('models.piFailed') :
    accountPending && status?.state === 'exited'
      ? t(status.detail === 'DSH_ACCOUNT_REQUIRED' ? 'models.dshLogin' : 'models.dshFailed')
      : !draft && agentInfo && options === null
      ? status?.state === 'exited'
        ? t('chat.composer.agentExited', {
            name: agentInfo.name,
            detail: status.detail ? `: ${status.detail}` : '',
          })
        : t('chat.composer.startingAgent', { name: agentInfo.name })
      : null

  const addEntries: MenuEntry[] = [{
    id: 'attachments',
    label: t('chat.composer.filesAndFolders'),
    description: t('chat.composer.pasteAndDrop'),
    icon: <IconPaperclip size={16} />,
    onSelect: () => pickFiles(),
  }]
  if (commands.length) addEntries.push({
    id: 'commands',
    label: t('chat.composer.skillsAndCommands'),
    description: t('chat.composer.fromActiveAgent'),
    icon: <IconTools size={16} />,
    onSelect: () => {
      setCommandIndex(0)
      setCommandOpen(true)
      requestAnimationFrame(() => textareaRef.current?.focus())
    },
  })

  const modeKind = modeOpt ? current(modeOpt)?.kind ?? modeOpt.current_value : undefined

  return (
    <div className="composer-area">
      {showCommands && (
        <div
          className="composer-command-panel"
          id={commandListId}
          role="listbox"
          aria-label={t('chat.composer.commandsAria')}
        >
          {visibleCommands.length > 0 ? (
            visibleCommands.map((command, index) => {
              const name = insertedCommand(command).trimEnd()
              return (
                <button
                  key={command.name}
                  type="button"
                  role="option"
                  id={`${commandListId}-${index}`}
                  ref={index === activeIndex ? selectedCommand : undefined}
                  tabIndex={-1}
                  onMouseDown={event => event.preventDefault()}
                  aria-selected={index === activeIndex}
                  className={`composer-command${index === activeIndex ? ' is-selected' : ''}`}
                  onMouseMove={() => { if (activeIndex !== index) setCommandIndex(index) }}
                  onClick={() => chooseCommand(command)}
                >
                  <code>{name}</code>
                  <span>{command.description}</span>
                  {command.input?.hint && <small>{command.input.hint}</small>}
                </button>
              )
            })
          ) : (
            <div className="composer-command-empty">
              {t('chat.composer.noCommands')}
            </div>
          )}
        </div>
      )}

      <div
        className={`composer${dragging ? ' dragging' : ''}`}
        {...dragHandlers}
      >
        {attachments.length > 0 && (
          <div className="attachments">
            {attachments.map((a) => (
              <div
                key={a.id}
                className={`attach attach-${a.type}`}
                title={a.type === 'file' ? a.path : a.name}
              >
                {a.type === 'image' ? (
                  <ImageThumbnail image={a} />
                ) : (
                  <>
                    <IconFile size={14} />
                    <span className="attach-name">{a.name}</span>
                  </>
                )}
                <button
                  type="button"
                  className="attach-remove"
                  aria-label={t('chat.composer.removeAttachment', {
                    name: a.name,
                  })}
                  onClick={() => {
                    setFiles(previous => ({
                      ...previous, attachments: previous.attachments.filter(file => file.id !== a.id),
                    }))
                    textareaRef.current?.focus({ preventScroll: true })
                  }}
                >
                  <IconClose size={11} />
                </button>
              </div>
            ))}
          </div>
        )}
        {attachmentNotice && (
          <div className="attachment-notice" role="status">
            <IconWarning size={13} />
            <span>{attachmentNotice}</span>
            <button
              type="button"
              className="icon-btn small"
              onClick={() => setFiles(previous => ({ ...previous, attachmentNotice: null }))}
              aria-label={t('chat.composer.dismissNotice')}
            >
              <IconClose size={12} />
            </button>
          </div>
        )}

        {imageBlocked && (
          <p className="composer-hint image-input-warning" id={imageErrorId} role="alert">
            <IconWarning size={15} aria-hidden="true" />
            {t('modelCapabilities.removeImages')}
          </p>
        )}
        <textarea
          ref={textareaRef}
          aria-describedby={imageBlocked ? imageErrorId : undefined}
          rows={1}
          placeholder={placeholder}
          aria-label={placeholder}
          aria-keyshortcuts="Enter"
          aria-controls={showCommands ? commandListId : undefined}
          aria-autocomplete="list"
          aria-activedescendant={activeIndex >= 0 ? `${commandListId}-${activeIndex}` : undefined}
          value={text}
          onFocus={onPrepare}
          onBlur={() => setCommandOpen(false)}
          onChange={(e) => {
            setText(e.target.value)
            setCommandOpen(hasCommandQuery(e.target.value) && !/\s$/.test(e.target.value))
            setCommandIndex(0)
          }}
          onPaste={onPaste}
          onKeyDown={(e) => {
            const key = composerShortcut(e.nativeEvent)
            if (showCommands && activeIndex >= 0) {
              if (key === 'ArrowDown' || key === 'ArrowUp') {
                e.preventDefault()
                const direction = key === 'ArrowDown' ? 1 : -1
                setCommandIndex((activeIndex + direction + visibleCommands.length) % visibleCommands.length)
                return
              }
              if (key === 'Enter') {
                e.preventDefault()
                chooseCommand(visibleCommands[activeIndex])
                return
              }
            }
            if (key === 'Escape' && (showCommands || (streaming && !cancelling))) {
              e.preventDefault()
              if (showCommands) setCommandOpen(false)
              else onCancel()
            }
            if (key === 'Enter') {
              e.preventDefault()
              submit()
            }
          }}
        />

        {preparing && <p className="composer-hint" role="status">{t('composerFeedback.preparing')}</p>}
        {streaming && hasContent && !preparing && !imageBlocked && (
          <p className="composer-hint" role="status">
            {t(unavailable ? 'start.wait' : 'start.steer')}
          </p>
        )}
        {hint && (
          <p
            className={`composer-hint${status?.state === 'exited' ? ' is-error' : ''}`}
            role={status?.state === 'exited' ? 'alert' : 'status'}
          >
            {hint}
            {noAgent && <button className="runtime-link" type="button" onClick={onManageAgents}>
              {t('start.manageAgents')}
            </button>}
          </p>
        )}

        <div className="composer-row">
          <div className="composer-group">
            <Menu plain className="composer-add" triggerClassName="plus composer-add-trigger"
              trigger={<IconPlus size={18} />} entries={addEntries}
              disabled={noAgent} ariaLabel={t('chat.composer.addFilesAria')} title={t('chat.composer.addFilesAria')} />
            {modeOpt && (
              <Menu
                className="permission-menu"
                ariaKeyShortcuts="Meta+Shift+M Control+Shift+M"
                triggerClassName={`pill${highAccess(modeKind) ? ' pill-warn' : ''}`}
                trigger={
                  <>
                    {modeIcon(modeKind)}
                    <span className="pill-label">{currentName(modeOpt)}</span>
                  </>
                }
                entries={selectEntries(modeOpt, true)}
                disabled={settingConfig !== null || streaming || submitting}
                ariaLabel={t('start.permissionLabel') + ' · ' + currentName(modeOpt)}
                title={t('start.permissionLabel')}
              />
            )}
          </div>
          <div className="composer-group" onFocusCapture={onPrepare} onPointerDownCapture={onPrepare}>
            <ModelPicker
              agents={agents}
              agent={agent}
              optionsByAgent={optionsByAgent}
              statusByAgent={statusByAgent}
              hasChat={hasChat}
              busy={settingConfig !== null || streaming || submitting}
              onSetConfig={onSetConfig}
              onManage={onManageModels}
            />
            {restEntries.length > 0 && (
              <Menu
                align="end"
                plain
                triggerClassName="composer-more"
                trigger={<IconMore size={16} />}
                entries={restEntries}
                disabled={settingConfig !== null || streaming || submitting}
                ariaLabel={t('chat.composer.moreOptions')}
                title={t('chat.composer.moreOptions')}
              />
            )}
            {streaming && (
              <button
                type="button"
                className={`send stop${cancelling ? ' is-cancelling' : ''}`}
                onClick={onCancel}
                disabled={cancelling}
                aria-busy={cancelling}
                title={
                  cancelling
                    ? t('chat.composer.stopping')
                    : t('chat.composer.stopResponse')
                }
                aria-label={
                  cancelling
                    ? t('chat.composer.stoppingResponseAria')
                    : t('chat.composer.stopResponseAria')
                }
              >
                {cancelling ? <span className="cloud-spinner" aria-hidden="true" />
                  : <IconStop size={13} fill="currentColor" />}
              </button>
            )}
            {(!streaming || hasContent) && (
              <button
                type="button"
                className="send"
                disabled={!canSend}
                aria-busy={submitting}
                onClick={submit}
                title={
                  needsChat
                    ? t('chat.composer.startNewChat')
                    : streaming
                      ? t('start.steer')
                      : t('chat.composer.sendMessage')
                }
                aria-label={submitting ? t('composerFeedback.sending')
                  : streaming ? t('start.steer') : t('chat.composer.sendMessage')}
              >
                {submitting ? <span className="cloud-spinner" aria-hidden="true" />
                  : <IconArrowUp size={18} />}
              </button>
            )}
          </div>
        </div>
      </div>
      {draft && (
        <div className={`composer-location${code ? ' code-location' : ''}`}>
          <TaskLocationPicker location="local" onChange={() => onChooseCloud(text)} disabled={submitting || preparing || !hasChat} />
          <Menu
            compact
            side="bottom"
            className="task-agent-picker"
            inlineDesc
            ariaLabel={preferredName ? t('start.chooseAgent', { name: preferredName }) : t('runtimeSetup.choose')}
            disabled={submitting || preparing || !hasChat || streaming || settingConfig !== null}
            trigger={<><Bot size={15} aria-hidden="true" /><span className="pill-label">{preferredName ?? t('runtimeSetup.choose')}</span></>}
            entries={[
              ...agents.filter(item => item.available).map(item => ({
                id: item.id, label: item.name, checked: item.id === agent,
                onSelect: () => {
                  onChooseAgent(item.id)
                  setCommandOpen(false)
                  textareaRef.current?.focus({ preventScroll: true })
                },
              })),
              ...agents.filter(item => !item.available && item.runtime).map(item => ({
                id: item.id, label: item.name,
                description: t(item.runtime?.source === 'system' || item.runtime?.source === 'managed'
                  ? 'common.enable' : item.runtime?.downloadBytes ? 'runtimeSetup.download' : 'settings.localProviders.setupGuide'),
                onSelect: () => onSetupAgent(item.id),
              })),
              { separator: 'manage' },
              { id: 'manage', label: t('start.manageAgents'), icon: <Settings2 size={15} />, onSelect: onManageAgents },
            ]}
          />
          <ProjectPicker
            projects={projects}
            selectedId={draftProjectId}
            onChoose={onChooseProject}
            onAdd={onAddProject}
          />
        </div>
      )}
      {draft && (
        <TaskSuggestions
          onBrowseKnowledge={onBrowseKnowledge}
          onPrompt={(prompt, needsFile) => {
            if (needsFile && !attachments.length) {
              pickFiles(prompt)
              return
            }
            setText(previous => appendSuggestion(previous, prompt))
            textareaRef.current?.focus()
          }}
        />
      )}
    </div>
  )
}
