import type { ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { markdownComponents } from '../../src/renderer/src/MarkdownBlocks'

const markdown = `| Metric | Q3 | Q4 | Change |
| --- | ---: | ---: | ---: |
| Active workspaces | 1,240 | 1,518 | +22.4% |
| Weekly completed tasks | 8,932 | 11,004 | +23.2% |
| Median response time | 4.8s | 3.9s | -18.8% |`

export default {
  name: 'Markdown table actions',
  widths: [720, 390, 320],
  render(): ReactNode {
    return (
      <div className="md">
        <Markdown remarkPlugins={[remarkGfm]} components={markdownComponents}>{markdown}</Markdown>
      </div>
    )
  },
}
