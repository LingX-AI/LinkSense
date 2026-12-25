export interface SkillPromptEntry {
  name: string
  content: string
}

export function expandSkillPrompt(text: string, skills: readonly SkillPromptEntry[]): string {
  if (!skills.length || !text) return text
  const byName = new Map(skills.map(skill => [skill.name, skill]))
  const render = (skill: SkillPromptEntry) => `<skill name="${skill.name}">\n${skill.content.trim()}\n</skill>`

  // Slash form invokes one skill at the start of the message, with trailing text as arguments.
  const slash = /^\s*\/([\p{L}\p{N}._:-]+)(?=$|\s)/u.exec(text)
  const slashSkill = slash ? byName.get(slash[1]) : undefined
  if (slash && slashSkill) {
    const rest = text.slice(slash[0].length).trim()
    const block = render(slashSkill)
    return rest ? `${block}\n\n${rest}` : block
  }

  // Dollar form ($name) references skills inline, matching the picker token.
  return text.replace(/(^|\s)\$([\p{L}\p{N}._:-]+)/gu, (match, space: string, name: string) => {
    const skill = byName.get(name)
    return skill ? `${space}${render(skill)}` : match
  })
}
