import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, ChevronLeft, ChevronRight, Paperclip, Plus, Sparkles } from 'lucide-react'
import { ResourceOptions } from './CloudResourcePicker'
import { COMPOSER_PLUS_TRIGGER } from './ComposerInput'
import { PILL_CHEVRON_CLASS, POPOVER_ITEM_BODY_CLASS, POPOVER_ITEM_CLASS, POPOVER_ITEM_DESC_CLASS, POPOVER_ITEM_ICON_CLASS, POPOVER_ITEM_LABEL_CLASS } from './Menu'
import type { CloudResource } from './cloudResources'
import { IconButton } from '@/components/ui/button'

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
    rootRef.current?.querySelector<HTMLButtonElement>('[role^=menuitem]:not(:disabled)')?.focus()
  }, [open, view])

  return (
    <div className="composer-add relative flex-none min-w-0 -ms-[10px]">
      <Popover
        open={open}
        onOpenChange={next => {
          setOpen(next)
          if (!next) setView('menu')
        }}
      >
        <PopoverTrigger
          type="button"
          className={`${COMPOSER_PLUS_TRIGGER} composer-add-trigger`}
          aria-label={t('chat.composer.addFilesAria')}
          disabled={disabled}
        >
          <Plus size={18} />
        </PopoverTrigger>
        <PopoverContent
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          className={view === 'resources' ? 'cloud-add-menu cloud-resource-panel flex flex-col w-[min(320px,var(--available-width))] p-2' : 'cloud-add-menu'}
          data-trigger="cloud-composer-add"
          role="menu"
          aria-label={t('chat.composer.addFilesAria')}
        >
              {view === 'resources' ? (
                <>
                  <IconButton bare
                    type="button"
                    className={`${POPOVER_ITEM_CLASS} cloud-add-back`}
                    role="menuitem"
                    onClick={() => setView('menu')}
                  >
                    <span className={POPOVER_ITEM_ICON_CLASS}><ChevronLeft size={16} /></span>
                    <span className={POPOVER_ITEM_BODY_CLASS}>
                      <span className={POPOVER_ITEM_LABEL_CLASS}>{t('cloud.resources.title')}</span>
                    </span>
                  </IconButton>
                  <ResourceOptions
                    selection={resources}
                    skillsAvailable={skillsAvailable}
                    disabled={resourceDisabled}
                    onChange={onResourcesChange}
                  />
                </>
              ) : (
                <div ref={rootRef}>
                  <IconButton bare
                    type="button"
                    className={POPOVER_ITEM_CLASS}
                    role="menuitem"
                    data-cloud-add="files"
                    disabled={resourceDisabled}
                    onClick={() => {
                      onPickFiles()
                      setOpen(false)
                    }}
                  >
                    <span className={POPOVER_ITEM_ICON_CLASS}><Paperclip size={16} /></span>
                    <span className={POPOVER_ITEM_BODY_CLASS}>
                      <span className={POPOVER_ITEM_LABEL_CLASS}>{t('conversationActions.attachFiles')}</span>
                      <span className={POPOVER_ITEM_DESC_CLASS}>{t('chat.composer.pasteAndDrop')}</span>
                    </span>
                  </IconButton>
                  {resourcePickerAvailable && (
                    <IconButton bare
                      type="button"
                      className={POPOVER_ITEM_CLASS}
                      role="menuitem"
                      data-cloud-add="resources"
                      disabled={resourceDisabled}
                      onClick={() => setView('resources')}
                    >
                      <span className={POPOVER_ITEM_ICON_CLASS}><Sparkles size={16} /></span>
                      <span className={POPOVER_ITEM_BODY_CLASS}>
                        <span className={POPOVER_ITEM_LABEL_CLASS}>{t('cloud.resources.title')}</span>
                      </span>
                      <ChevronRight size={14} className={PILL_CHEVRON_CLASS} aria-hidden="true" />
                    </IconButton>
                  )}
                  <IconButton bare
                    type="button"
                    className={POPOVER_ITEM_CLASS}
                    role="menuitem"
                    data-cloud-add="prompts"
                    onClick={() => {
                      setOpen(false)
                      onOpenPromptLibrary()
                    }}
                  >
                    <span className={POPOVER_ITEM_ICON_CLASS}><BookOpen size={16} /></span>
                    <span className={POPOVER_ITEM_BODY_CLASS}>
                      <span className={POPOVER_ITEM_LABEL_CLASS}>{t('promptLibrary.open')}</span>
                      <span className={POPOVER_ITEM_DESC_CLASS}>{t('promptLibrary.openDescription')}</span>
                    </span>
                  </IconButton>
                </div>
              )}
        </PopoverContent>
      </Popover>
    </div>
  )
}
