import { Popover } from '@base-ui/react/popover'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, ChevronLeft, ChevronRight, Paperclip, Plus, Sparkles } from 'lucide-react'
import { ResourceOptions } from './CloudResourcePicker'
import { COMPOSER_PLUS_TRIGGER } from './ComposerInput'
import { PILL_CHEVRON_CLASS } from './Menu'
import type { CloudResource } from './cloudResources'

interface Props {
  disabled: boolean
  resourceDisabled: boolean
  resourcePickerAvailable: boolean
  skillsAvailable?: boolean
  resources: CloudResource[]
  onResourcesChange: (selection: CloudResource[]) => void
  onPickFiles: () => void
  onOpenPromptLibrary: () => void
}

export function CloudComposerAddMenu({
  disabled,
  resourceDisabled,
  resourcePickerAvailable,
  skillsAvailable,
  resources,
  onResourcesChange,
  onPickFiles,
  onOpenPromptLibrary,
}: Props) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<'menu' | 'resources'>('menu')
  const rootRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open || view !== 'menu') return
    rootRef.current?.querySelector<HTMLButtonElement>('.popover-item:not(:disabled)')?.focus()
  }, [open, view])

  return (
    <div className="menu composer-add -ms-[10px]">
      <Popover.Root
        open={open}
        onOpenChange={next => {
          setOpen(next)
          if (!next) setView('menu')
        }}
      >
        <Popover.Trigger
          type="button"
          className={`${COMPOSER_PLUS_TRIGGER} composer-add-trigger${open ? ' pill-open' : ''}`}
          aria-label={t('chat.composer.addFilesAria')}
          disabled={disabled}
        >
          <Plus size={18} />
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Positioner
            side="top"
            align="start"
            sideOffset={6}
            collisionPadding={8}
            className="menu-position"
          >
            <Popover.Popup
              className={`popover cloud-add-menu${view === 'resources' ? ' cloud-resource-panel' : ''}`}
              data-browser-occluder=""
              data-trigger="cloud-composer-add"
              role="menu"
              aria-label={t('chat.composer.addFilesAria')}
            >
              {view === 'resources' ? (
                <>
                  <button
                    type="button"
                    className="popover-item cloud-add-back"
                    role="menuitem"
                    onClick={() => setView('menu')}
                  >
                    <span className="popover-item-icon"><ChevronLeft size={16} /></span>
                    <span className="popover-item-body">
                      <span className="popover-item-label">{t('cloud.resources.title')}</span>
                    </span>
                  </button>
                  <ResourceOptions
                    selection={resources}
                    skillsAvailable={skillsAvailable}
                    disabled={resourceDisabled}
                    onChange={onResourcesChange}
                  />
                </>
              ) : (
                <div ref={rootRef}>
                  <button
                    type="button"
                    className="popover-item"
                    role="menuitem"
                    data-cloud-add="files"
                    disabled={resourceDisabled}
                    onClick={() => {
                      onPickFiles()
                      setOpen(false)
                    }}
                  >
                    <span className="popover-item-icon"><Paperclip size={16} /></span>
                    <span className="popover-item-body">
                      <span className="popover-item-label">{t('conversationActions.attachFiles')}</span>
                      <span className="popover-item-desc">{t('chat.composer.pasteAndDrop')}</span>
                    </span>
                  </button>
                  {resourcePickerAvailable && (
                    <button
                      type="button"
                      className="popover-item"
                      role="menuitem"
                      data-cloud-add="resources"
                      disabled={resourceDisabled}
                      onClick={() => setView('resources')}
                    >
                      <span className="popover-item-icon"><Sparkles size={16} /></span>
                      <span className="popover-item-body">
                        <span className="popover-item-label">{t('cloud.resources.title')}</span>
                      </span>
                      <ChevronRight size={14} className={PILL_CHEVRON_CLASS} aria-hidden="true" />
                    </button>
                  )}
                  <button
                    type="button"
                    className="popover-item"
                    role="menuitem"
                    data-cloud-add="prompts"
                    onClick={() => {
                      setOpen(false)
                      onOpenPromptLibrary()
                    }}
                  >
                    <span className="popover-item-icon"><BookOpen size={16} /></span>
                    <span className="popover-item-body">
                      <span className="popover-item-label">{t('promptLibrary.open')}</span>
                      <span className="popover-item-desc">{t('promptLibrary.openDescription')}</span>
                    </span>
                  </button>
                </div>
              )}
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>
    </div>
  )
}
