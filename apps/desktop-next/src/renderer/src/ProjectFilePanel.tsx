import type { ProjectFilePreview } from '../../shared/protocol'
import { FilePreviewContent } from './FilePreviewContent'

export function ProjectFilePanel({ file, onOpen, onRetry }: { file: ProjectFilePreview; onOpen: () => void; onRetry: () => void }) {
  return (
    <FilePreviewContent
      name={file.name}
      extension={file.extension}
      previewUrl={file.previewUrl}
      content={file.content}
      workbook={file.workbook}
      renderedHtml={file.renderedHtml}
      truncated={file.truncated}
      line={file.line}
      column={file.column}
      onOpen={onOpen}
      onRetry={onRetry}
    />
  )
}
