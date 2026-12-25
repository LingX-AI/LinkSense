import { describe, expect, it } from 'vitest'

import { buildNextStepSuggestionPrompt, cleanSuggestion } from '../src/next-step-suggestion.js'

describe('next-step suggestions', () => {
  it('builds a bounded, role-labelled prompt from recent messages', () => {
    const prompt = buildNextStepSuggestionPrompt([
      { role: 'user', text: 'Inspect the failing test' },
      { role: 'assistant', text: 'The assertion fails because the value is stale.' },
    ])
    expect(prompt).toContain('User: Inspect the failing test')
    expect(prompt).toContain('Assistant: The assertion fails because the value is stale.')
    expect(prompt).toContain('Return only one concise, actionable sentence.')
  })

  it('normalizes model formatting and rejects empty output', () => {
    expect(cleanSuggestion('  - Run the focused test\nThen explain it')).toBe('Run the focused test')
    expect(cleanSuggestion('"Review the changed files"')).toBe('Review the changed files')
    expect(cleanSuggestion('  ')).toBeNull()
  })

  it('caps the returned suggestion', () => {
    const value = cleanSuggestion('x'.repeat(500))
    expect(value).toHaveLength(240)
  })
})
