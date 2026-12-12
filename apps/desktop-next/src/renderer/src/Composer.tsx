import { ExecutionModeSwitch } from './ExecutionModeSwitch'
import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent } from 'react'
import { useTranslation } from 'react-i18next'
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
import { Menu, useDismiss, type MenuEntry } from './Menu'
import { ModelPicker } from './ModelPicker'
import { ProjectPicker } from './ProjectPicker'
import {
  IconArrowUp,
  IconBulb,
  IconClose,
  IconFile,
  IconHand,
  IconMore,
  IconPaperclip,
  IconPlus,
  IconShield,
  IconStop,
  IconTools,
  IconWarning,
} from './icons'
import {
  filterCommands,
  hasCommandQuery,
  insertedCommand,
} from './commandPresentation'
import {
  composerCanSend,
  useComposerDrop,
  useComposerSubmission,
} from './useComposer'

type SelectOption = Extract<AgentConfigOption, { type: 'select' }>

/** Icon for a permission mode, from the kind the agent tags it with. */
function modeIcon(kind: string | undefined, size = 15) {
  switch (kind) {
    case 'full_access':
      return <IconWarning size={size} />
    case 'plan':
      return <IconBulb size={size} />
    case 'auto_review':
      return <IconShield size={size} />
    default:
      return <IconHand size={size} />
  }
}

export interface LocalComposerDraft {
  text: string
  attachments: AttachmentDraft[]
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
  incomingDraft: { text: string } | null
  onReceiveDraft: () => void
  onChooseCloud: (text: string) => void
  /** Session options per agent for this task; null until that session reports them. */
  optionsByAgent: Partial<Record<AgentId, AgentConfigOption[] | null>>
  statusByAgent: Partial<Record<AgentId, AgentStatus | null>>
  settingConfig: string | null
  onSetConfig: (agent: AgentId, configId: string, value: string | boolean) => void
  commands: AvailableCommand[]
  streaming: boolean
  cancelling: boolean
  onSend: (text: string, attachments: Attachment[], interrupt: boolean) => Promise<boolean>
  onCancel: () => void
}

export function Composer({
  draft,
  savedDraft,
  onRememberDraft,
  hasChat,
  projects,
  draftProjectId,
  onChooseProject,
  onAddProject,
  agents,
  agent,
  incomingDraft,
  onReceiveDraft,
  onChooseCloud,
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
  const [text, setText] = useState(() => savedDraft?.text ?? '')
  const options = agent ? (optionsByAgent[agent] ?? null) : null
  const status = agent ? (statusByAgent[agent] ?? null) : null
  const set = (configId: string, value: string | boolean) => {
    if (agent) onSetConfig(agent, configId, value)
  }
  const [attachments, setAttachments] = useState<AttachmentDraft[]>(() => savedDraft?.attachments ?? [])
  const [attachmentNotice, setAttachmentNotice] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const [commandOpen, setCommandOpen] = useState(false)
  const [commandIndex, setCommandIndex] = useState(0)
  const composerAreaRef = useRef<HTMLDivElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)

  useLayoutEffect(() => {
    onRememberDraft?.(() => ({ text, attachments }))
  }, [attachments, onRememberDraft, text])

  useEffect(() => {
    if (!draft || !incomingDraft) return
    setText(incomingDraft.text)
    onReceiveDraft()
    textareaRef.current?.focus()
  }, [draft, incomingDraft, onReceiveDraft])

  useDismiss(composerAreaRef, addOpen || commandOpen, () => {
    setAddOpen(false)
    setCommandOpen(false)
  })

  const visibleCommands = filterCommands(commands, hasCommandQuery(text) ? text : '')
  const showCommands = commands.length > 0 && (commandOpen || hasCommandQuery(text))
  const chooseCommand = (command: AvailableCommand) => {
    setText(insertedCommand(command))
    setCommandOpen(false)
    requestAnimationFrame(() => textareaRef.current?.focus())
  }

  const agentInfo = agents.find((a) => a.id === agent) ?? null
  const noAgent = !agents.some((a) => a.available)
  const needsChat = !hasChat
  const hasContent = text.trim().length > 0 || attachments.length > 0
  const unavailable = noAgent || needsChat
  const submissionEnabled = !unavailable && hasContent

  const addFiles = (files: Iterable<File>) => {
    void draftsFromFiles(files, t).then(({ drafts, notices }) => {
      const merged = mergeDrafts(attachments, drafts)
      setAttachments(merged.drafts)
      const allNotices = [
        ...notices,
        ...merged.duplicateNames.map((name) =>
          t('chat.composer.duplicateAttached', { name }),
        ),
      ]
      setAttachmentNotice(allNotices.length ? allNotices.join('. ') : null)
    })
  }
  const pickFiles = async () => {
    const paths = await window.linksense.pickFiles()
    if (paths.length === 0) return
    const merged = mergeDrafts(attachments, draftsFromPaths(paths))
    setAttachments(merged.drafts)
    const duplicateCount = merged.duplicateNames.length
    setAttachmentNotice(
      duplicateCount > 0
        ? t('chat.composer.duplicateSkipped', { count: duplicateCount })
        : null,
    )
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
      setAttachments([])
      const sent = await onSend(
        draftText.trim(),
        draftAttachments.map(toAttachment),
        streaming,
      )
      if (!sent) {
        // A send can fail after the user has moved to a different task.
        onRememberDraft?.(previous => ({
          text: previous.text || draftText,
          attachments: mergeDrafts(previous.attachments, draftAttachments).drafts,
        }))
        setText((current) => current || draftText)
        setAttachments((current) => mergeDrafts(current, draftAttachments).drafts)
      }
      return sent
    },
  })
  const { dragging, dragHandlers } = useComposerDrop({
    disabled: false,
    onFiles: addFiles,
  })
  const canSend = composerCanSend({
    unavailable,
    busy: false,
    submitting,
    uploading: false,
    hasContent,
  })
  const submit = () => {
    void submitDraft()
  }

  const placeholder = noAgent
    ? t('chat.composer.unavailable')
    : t('chat.composer.placeholder')

  // Permissions sit on the left. Model and effort share a picker on the right.
  // Values go back to the agent untouched.
  const select = (category: string): SelectOption | undefined =>
    options?.find((o): o is SelectOption => o.type === 'select' && o.category === category)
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
  const currentName = (o: SelectOption) => current(o)?.name ?? o.current_value

  const selectEntries = (o: SelectOption, icons = false): MenuEntry[] => {
    const entries: MenuEntry[] = []
    let group: string | undefined
    for (const v of o.options) {
      if (v.group !== undefined && v.group !== group) {
        group = v.group
        entries.push({ section: group })
      }
      entries.push({
        id: v.value,
        label: v.name,
        description: v.description,
        icon: icons ? modeIcon(v.kind, 15) : undefined,
        checked: v.value === o.current_value,
        disabled: v.disabled,
        onSelect: () => set(o.id, v.value),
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
    !draft && agentInfo && options === null
      ? status?.state === 'exited'
        ? t('chat.composer.agentExited', {
            name: agentInfo.name,
            detail: status.detail ? `: ${status.detail}` : '',
          })
        : t('chat.composer.startingAgent', { name: agentInfo.name })
      : null

  const modeKind = modeOpt ? current(modeOpt)?.kind : undefined

  return (
    <div
      className="composer-area"
      ref={composerAreaRef}
      onMouseDownCapture={(event) => {
        if (!addOpen && !commandOpen) return
        const target = event.target as Element
        if (target.closest('.composer-add-panel, .composer-command-panel, .composer-add-trigger')) return
        setAddOpen(false)
        setCommandOpen(false)
      }}
    >
      {draft && (
        <div className="composer-above">
          <ProjectPicker
            projects={projects}
            selectedId={draftProjectId}
            onChoose={onChooseProject}
            onAdd={onAddProject}
          />
        </div>
      )}

      {addOpen && (
        <div
          className="composer-add-panel"
          role="menu"
          aria-label={t('chat.composer.addFilesAria')}
        >
          <div className="composer-add-heading">
            {t('chat.composer.addHeading')}
          </div>
          <button
            type="button"
            className="composer-add-item"
            role="menuitem"
            onClick={() => {
              setAddOpen(false)
              void pickFiles()
            }}
          >
            <IconPaperclip size={17} />
            <span className="composer-add-label">
              {t('chat.composer.filesAndFolders')}
            </span>
            <span className="composer-add-description">
              {t('chat.composer.pasteAndDrop')}
            </span>
          </button>
          {commands.length > 0 && (
            <button
              type="button"
              className="composer-add-item"
              role="menuitem"
              onClick={() => {
                setAddOpen(false)
                setCommandOpen(true)
                requestAnimationFrame(() => textareaRef.current?.focus())
              }}
            >
              <IconTools size={17} />
              <span className="composer-add-label">
                {t('chat.composer.skillsAndCommands')}
              </span>
              <span className="composer-add-description">
                {t('chat.composer.fromActiveAgent')}
              </span>
            </button>
          )}
        </div>
      )}

      {showCommands && (
        <div
          className="composer-command-panel"
          role="listbox"
          aria-label={t('chat.composer.commandsAria')}
        >
          {visibleCommands.length > 0 ? (
            visibleCommands.map((command, index) => {
              const name = command.name.startsWith('$') ? command.name : `/${command.name}`
              return (
                <button
                  key={command.name}
                  type="button"
                  role="option"
                  aria-selected={index === commandIndex}
                  className={`composer-command${index === commandIndex ? ' is-selected' : ''}`}
                  onMouseEnter={() => setCommandIndex(index)}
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
        className={`composer${noAgent ? ' composer-disabled' : ''}${dragging ? ' dragging' : ''}`}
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
                  <img src={`data:${a.mime_type};base64,${a.data}`} alt={a.name} />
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
                  onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))}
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
              onClick={() => setAttachmentNotice(null)}
              aria-label={t('chat.composer.dismissNotice')}
            >
              <IconClose size={12} />
            </button>
          </div>
        )}

        <textarea
          ref={textareaRef}
          rows={1}
          placeholder={placeholder}
          value={text}
          disabled={noAgent}
          onFocus={() => setAddOpen(false)}
          onChange={(e) => {
            setText(e.target.value)
            setCommandIndex(0)
          }}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (showCommands && visibleCommands.length > 0) {
              if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
                e.preventDefault()
                const direction = e.key === 'ArrowDown' ? 1 : -1
                setCommandIndex((index) =>
                  (index + direction + visibleCommands.length) % visibleCommands.length,
                )
                return
              }
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                chooseCommand(visibleCommands[commandIndex] ?? visibleCommands[0])
                return
              }
            }
            if (e.key === 'Escape') {
              if (showCommands) {
                e.preventDefault()
                setCommandOpen(false)
                if (hasCommandQuery(text)) setText('')
                return
              }
              if (streaming) {
                e.preventDefault()
                onCancel()
              }
              return
            }
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              submit()
            }
          }}
        />

        <div className="composer-row">
          <div className="composer-group">
            <button
              type="button"
              className={`plus composer-add-trigger${addOpen ? ' pill-open' : ''}`}
              disabled={noAgent}
              aria-label={t('chat.composer.addFilesAria')}
              aria-haspopup="menu"
              aria-expanded={addOpen}
              title={t('chat.composer.addFilesAria')}
              onClick={() => setAddOpen((open) => !open)}
            >
              <IconPlus size={17} />
            </button>
            {draft && (
              <ExecutionModeSwitch
                mode="local"
                onChange={mode => { if (mode === 'cloud') onChooseCloud(text) }}
                disabled={streaming || submitting}
              />
            )}
            {modeOpt && (
              <Menu
                plain
                triggerClassName={`pill${modeKind === 'full_access' ? ' pill-warn' : ''}`}
                trigger={
                  <>
                    {modeIcon(modeKind)}
                    <span className="pill-label">{currentName(modeOpt)}</span>
                  </>
                }
                entries={selectEntries(modeOpt, true)}
                disabled={settingConfig === modeOpt.id || streaming || submitting}
                title={current(modeOpt)?.description ?? modeOpt.description ?? modeOpt.name}
              />
            )}
            {hint && (
              <span className={`composer-hint${status?.state === 'exited' ? ' is-error' : ''}`}>
                {hint}
              </span>
            )}
          </div>
          <div className="composer-group">
            <ModelPicker
              agents={agents}
              agent={agent}
              optionsByAgent={optionsByAgent}
              statusByAgent={statusByAgent}
              hasChat={hasChat}
              busy={settingConfig !== null || streaming || submitting}
              onSetConfig={onSetConfig}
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
            {streaming && !hasContent ? (
              <button
                type="button"
                className={`send stop${cancelling ? ' is-cancelling' : ''}`}
                onClick={onCancel}
                disabled={cancelling}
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
                <IconStop size={16} />
              </button>
            ) : (
              <button
                type="button"
                className="send"
                disabled={!canSend}
                onClick={submit}
                title={
                  needsChat
                    ? t('chat.composer.startNewChat')
                    : streaming
                      ? t('chat.composer.interruptAndSend')
                      : t('chat.composer.sendMessage')
                }
                aria-label={
                  streaming
                    ? t('chat.composer.interruptAndSendAria')
                    : t('chat.composer.sendMessage')
                }
              >
                <IconArrowUp size={18} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
