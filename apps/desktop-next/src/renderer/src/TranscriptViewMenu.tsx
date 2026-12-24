import { AlignLeft, Brain, Download, Eye, GitBranch, ListTree } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Menu, type MenuEntry } from './Menu'
import { useTranscriptViewControls } from './TranscriptViewContext'
import { iconButtonVariants } from '@/components/ui/button'

export function TranscriptViewMenu({
  onExport,
  onOpenRewind,
}: {
  onExport?: () => void
  onOpenRewind?: () => void
}) {
  const { t } = useTranslation()
  const { mode, setMode } = useTranscriptViewControls()
  const entries: MenuEntry[] = [
    { section: t('transcriptView.section') },
    {
      id: 'view-normal',
      icon: <AlignLeft size={15} aria-hidden="true" />,
      label: t('transcriptView.normal'),
      description: t('transcriptView.normalDesc'),
      checked: mode === 'normal',
      onSelect: mode === 'normal' ? undefined : () => setMode('normal'),
    },
    {
      id: 'view-thinking',
      icon: <Brain size={15} aria-hidden="true" />,
      label: t('transcriptView.thinking'),
      description: t('transcriptView.thinkingDesc'),
      checked: mode === 'thinking',
      onSelect: mode === 'thinking' ? undefined : () => setMode('thinking'),
    },
    {
      id: 'view-verbose',
      icon: <ListTree size={15} aria-hidden="true" />,
      label: t('transcriptView.verbose'),
      description: t('transcriptView.verboseDesc'),
      checked: mode === 'verbose',
      onSelect: mode === 'verbose' ? undefined : () => setMode('verbose'),
    },
  ]
  if (onExport || onOpenRewind) {
    entries.push({ separator: 'transcript-actions' })
    if (onExport) {
      entries.push({
        id: 'export-markdown',
        icon: <Download size={15} aria-hidden="true" />,
        label: t('sessionExport.exportMarkdown'),
        onSelect: onExport,
      })
    }
    if (onOpenRewind) {
      entries.push({
        id: 'rewind-branch',
        icon: <GitBranch size={15} aria-hidden="true" />,
        label: t('rewind.openAction'),
        endIcon: <kbd className="flex-none rounded border border-edge px-1 text-[10.5px] leading-4 text-subtle">Esc Esc</kbd>,
        onSelect: onOpenRewind,
      })
    }
  }
  return (
    <Menu
      className="transcript-view-menu"
      popoverClassName="w-[264px] max-w-[calc(100vw-24px)]"
      ariaLabel={t('transcriptView.menuLabel')}
      ariaKeyShortcuts="Control+O"
      plain
      align="end"
      side="bottom"
      triggerClassName={iconButtonVariants()}
      trigger={<Eye size={16} aria-hidden="true" />}
      entries={entries}
    />
  )
}
