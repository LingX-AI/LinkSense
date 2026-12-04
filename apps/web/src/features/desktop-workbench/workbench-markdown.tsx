import ReactMarkdown from "react-markdown"
import remarkGfm from "remark-gfm"

const remarkPlugins = [remarkGfm]

export default function WorkbenchMarkdown({ text }: { text: string }) {
  return (
    <div className="assistant-markdown min-w-0 wrap-anywhere [&_pre]:overflow-x-auto [&_table]:block [&_table]:max-w-full [&_table]:overflow-x-auto">
      <ReactMarkdown
        skipHtml
        remarkPlugins={remarkPlugins}
        components={{
          img: () => null,
          a: ({ children }) => <span>{children}</span>,
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  )
}
