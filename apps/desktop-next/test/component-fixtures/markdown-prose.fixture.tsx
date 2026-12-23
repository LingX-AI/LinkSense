import type { ReactNode } from 'react'
import Markdown from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { markdownComponents } from '../../src/renderer/src/MarkdownBlocks'
import { MESSAGE_PROSE } from '../../src/renderer/src/markdownProse'

const markdown = `# Heading one
## Heading two
### Heading three

A paragraph with **bold text**, *emphasis*, \`inline code\`, and a [link](https://example.com).

> Quoted text stays quiet and uses the secondary color.

- First item
- Second item with \`code\`
  - Nested item
1. Ordered one
2. Ordered two

\`\`\`ts
const answer = 42
console.log(answer)
\`\`\`

| Metric | Q3 | Q4 |
| --- | ---: | ---: |
| Active workspaces | 1,240 | 1,518 |
| Median response time | 4.8s | 3.9s |

---

Final paragraph after the rule.`

export default {
  name: 'Markdown prose',
  widths: [720],
  render(): ReactNode {
    return (
      <div className="msg-body">
        <div className={MESSAGE_PROSE}>
          <Markdown remarkPlugins={[remarkGfm]} rehypePlugins={[rehypeHighlight]} components={markdownComponents}>
            {markdown}
          </Markdown>
        </div>
      </div>
    )
  },
}
