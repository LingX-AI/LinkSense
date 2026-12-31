import type { ArtifactPreview } from '../../shared/protocol'
import { FilePreviewContent } from './FilePreviewContent'

export function ArtifactPanel({ artifact, onOpen, onRetry }: { artifact: ArtifactPreview; onOpen: () => void; onRetry: () => void }) {
  return (
    <FilePreviewContent
      name={artifact.name}
      extension={artifact.extension}
      previewUrl={artifact.previewUrl}
      content={artifact.content}
      workbook={artifact.workbook}
      renderedHtml={artifact.renderedHtml}
      truncated={artifact.truncated}
      trustedArtifact
      onOpen={onOpen}
      onRetry={onRetry}
    />
  )
}
