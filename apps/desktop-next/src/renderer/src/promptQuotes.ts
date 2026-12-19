import { sideChatSelectionMaximumLength } from '@linksense/shared'
import { z } from 'zod'

export const quoteLimit = sideChatSelectionMaximumLength
export const quoteCount = 8
export const quoteNoteLimit = 2_000
export const draftQuoteSourceSchema = z.strictObject({
  messageId: z.string().min(1).max(256),
  startContent: z.string().min(1).max(64),
  startOffset: z.number().int().nonnegative(),
  endContent: z.string().min(1).max(64),
  endOffset: z.number().int().nonnegative(),
})
export const draftQuotesSchema = z.array(z.strictObject({
  id: z.string().uuid(),
  text: z.string().min(1).max(quoteLimit),
  note: z.string().max(quoteNoteLimit),
  source: draftQuoteSourceSchema.optional(),
}))
export type DraftQuoteSource = z.infer<typeof draftQuoteSourceSchema>
export type DraftQuote = z.infer<typeof draftQuotesSchema>[number]

export function promptWithQuotes(quotes: readonly Pick<DraftQuote, 'text' | 'note'>[], body: string) {
  return [
    ...quotes.map(quote => quote.text.trim().split(/\r?\n/).map(line => '> ' + line).join('\n')),
    ...quotes.map(quote => quote.note.trim()),
    body.trim(),
  ].filter(Boolean).join('\n\n')
}

export function readPromptQuotes(prompt: string) {
  const quotes: string[] = []
  let body = prompt
  while (quotes.length < quoteCount) {
    const match = /^(> [^\n]*(?:\n> [^\n]*)*)(?:\n\n|$)/u.exec(body)
    if (!match) break
    const quote = match[1].split('\n').map(line => line.slice(2)).join('\n')
    if (!quote || quote.length > quoteLimit) break
    quotes.push(quote)
    body = body.slice(match[0].length)
  }
  return { quotes, body }
}
