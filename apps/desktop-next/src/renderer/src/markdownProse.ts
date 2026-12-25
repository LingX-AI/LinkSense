// Tailwind Typography classes shared by every Markdown surface. Desktop
// prose keeps the compact type scale used by the conversation transcript.
const DESKTOP_PROSE = [
  'md prose max-w-none',
  'prose-headings:font-semibold prose-headings:leading-[1.3]',
  'prose-h1:mt-5 prose-h1:mb-2 prose-h1:text-[20px]',
  'prose-h2:mt-5 prose-h2:mb-2 prose-h2:text-[18px]',
  'prose-h3:mt-5 prose-h3:mb-2 prose-h3:text-[16px]',
  'prose-h4:mt-5 prose-h4:mb-2 prose-h4:text-[16px]',
  'prose-p:mt-0 prose-p:mb-3',
  'prose-ul:mt-0 prose-ul:mb-3 prose-ul:pl-6',
  'prose-ol:mt-0 prose-ol:mb-3 prose-ol:pl-6',
  'prose-li:my-0 [&_li+li]:mt-1',
  'prose-a:[font-weight:inherit] prose-a:underline-offset-2 prose-a:decoration-subtle',
  'prose-strong:font-bold',
  'prose-blockquote:mx-0 prose-blockquote:mt-0 prose-blockquote:mb-3 prose-blockquote:border-solid prose-blockquote:border-y-0 prose-blockquote:border-r-0 prose-blockquote:border-l-2 prose-blockquote:pl-3 prose-blockquote:font-normal prose-blockquote:not-italic prose-blockquote:text-muted',
  'prose-hr:my-4 prose-hr:border-solid prose-hr:border-x-0 prose-hr:border-b-0',
  'prose-img:my-0',
  'prose-pre:mt-0 prose-pre:mb-3 prose-pre:rounded-[var(--r-md)] prose-pre:px-3.5 prose-pre:py-3 prose-pre:font-mono prose-pre:text-[13px] prose-pre:leading-[1.5]',
].join(' ')

export const MARKDOWN_PROSE = DESKTOP_PROSE

export const MESSAGE_PROSE = [
  DESKTOP_PROSE,
  'prose-h1:mt-3.5 prose-h1:text-[18px]',
  'prose-h2:mt-3.5 prose-h2:text-[16px]',
  'prose-h3:mt-3.5 prose-h3:text-[15px]',
  'prose-h4:mt-3.5 prose-h4:text-[15px]',
  'prose-p:mb-2 prose-ul:mb-2 prose-ol:mb-2 prose-blockquote:mb-2',
  '[--ls-prose-code-bg:var(--bg-bubble)]',
].join(' ')

export const NARRATIVE_PROSE = [
  DESKTOP_PROSE,
  'prose-p:mb-2 prose-ul:mb-2 prose-ol:mb-2 prose-blockquote:mb-2',
].join(' ')
