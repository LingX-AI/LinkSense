import assert from 'node:assert/strict'
import test from 'node:test'
import i18next from 'i18next'
import type { Part } from '../src/shared/protocol.ts'
import { enUS } from '../src/renderer/src/i18n/en-US.ts'
import { zhCN } from '../src/renderer/src/i18n/zh-CN.ts'
import {
  buildWorkTimeline,
  cancelStreamingFrame,
  describeToolGroup,
  formatWorkDuration,
  isContextCompaction,
  hasActiveTool,
  initialStreamingText,
  latestActiveToolId,
  latestLiveReasoning,
  latestReasoningLine,
  latestLiveToolId,
  liveActivityLabel,
  partitionAssistantParts,
  settleFinishedToolParts,
  shouldShowThinking,
  shouldShowWorkStatus,
  toolActivityKind,
  toolStepCommand,
  toolStepSummary,
  splitStableStreamingText,
  splitUserMessageText,
  streamingRevealStep,
  summarizeWorkDetails,
} from '../src/renderer/src/messagePresentation.ts'

const testI18n = i18next.createInstance()
await testI18n.init({
  resources: { 'en-US': { translation: enUS } },
  lng: 'en-US',
  fallbackLng: 'en-US',
  initImmediate: false,
  interpolation: { escapeValue: false },
})
const t = testI18n.t
const zhI18n = i18next.createInstance()
await zhI18n.init({
  resources: { 'zh-CN': { translation: zhCN } },
  lng: 'zh-CN',
  fallbackLng: 'zh-CN',
  initImmediate: false,
  interpolation: { escapeValue: false },
})

const thought = (text: string): Part => ({ type: 'thought', text })
const text = (value: string): Part => ({ type: 'text', text: value })
const event = (kind: string): Part => ({ type: 'event', kind, data: { sessionUpdate: kind } })
const phasedText = (value: string, phase: string): Part => ({
  type: 'text',
  text: value,
  _meta: { codex: { phase } },
})
const tool = (id: string, status: string): Part => ({
  type: 'tool_call',
  id,
  title: id,
  kind: 'execute',
  status,
})

test('older history with unclassified tools uses native names without overriding explicit categories', () => {
  const part = { type: 'tool_call', id: '1', title: 'Bash', kind: 'other', status: 'completed' } as const
  assert.equal(toolActivityKind(part), 'execute')
  assert.equal(toolActivityKind({ ...part, title: 'writeFile' }), 'edit')
  assert.equal(toolActivityKind({ ...part, title: 'mcp__private__Read' }), 'other')
  assert.equal(toolActivityKind({ ...part, kind: 'read' }), 'read')
  assert.equal(toolActivityKind({ ...part, kind: 'edit', title: 'Read' }), 'edit')
})

const compaction = (status: string): Part => ({
  type: 'tool_call',
  id: `compaction-${status}`,
  title: 'Compact conversation',
  kind: 'think',
  status,
  _meta: { contextCompaction: {} },
})

test('streaming keeps all accumulated temporary content visible until completion', () => {
  const commentary = text('Checking the system.')
  const previous = [thought('plan'), commentary, tool('first', 'completed'), thought('retry'), tool('second', 'failed')]
  const current = tool('third', 'in_progress')

  assert.deepEqual(partitionAssistantParts([...previous, current], true), {
    workParts: [commentary, previous[2], previous[4], current],
    visibleParts: [],
  })
})

test('Claude-style command bursts collapse into one live work activity', () => {
  const commentary = text('I will inspect the repository first.')
  const commands = Array.from({ length: 18 }, (_, index) =>
    tool(`command-${index + 1}`, index === 17 ? 'in_progress' : 'completed'),
  )

  const presentation = partitionAssistantParts([commentary, ...commands], true)
  assert.deepEqual(presentation, {
    workParts: [commentary, ...commands],
    visibleParts: [],
  })
  assert.deepEqual(
    buildWorkTimeline(presentation.workParts, t).map((entry) =>
      entry.type === 'activity' ? entry.activity.label : entry.type,
    ),
    ['narrative', 'Running 18 commands'],
  )
})

test('stored-only event parts never count as visible content while streaming', () => {
  const plan = thought('plan')
  const usage = event('usage_update')
  const inspect = tool('inspect', 'completed')

  assert.deepEqual(partitionAssistantParts([usage, plan], true), {
    workParts: [plan],
    visibleParts: [],
  })
  assert.deepEqual(partitionAssistantParts([usage, inspect, event('plan')], true), {
    workParts: [inspect],
    visibleParts: [],
  })
})

test('development server event parts stay hidden from the transcript', () => {
  const server: Part = { type: 'event', kind: 'dev_server', data: { schema_version: 1 } }
  const answer = text('Ready.')
  assert.deepEqual(partitionAssistantParts([server, answer], false), {
    workParts: [],
    visibleParts: [answer],
  })
})

test('event parts are neither work rows nor a boundary between adjacent tools', () => {
  const readA: Part = { ...tool('Read a.ts', 'completed'), kind: 'read' }
  const readB: Part = { ...tool('Read b.ts', 'completed'), kind: 'read' }
  const usage = event('usage_update')
  const answer = text('Done.')

  assert.deepEqual(partitionAssistantParts([readA, usage, readB, usage, answer], false), {
    workParts: [readA, readB],
    visibleParts: [answer],
  })
  assert.deepEqual(buildWorkTimeline([readA, usage, readB], t), [
    {
      type: 'activity',
      activity: { kind: 'read', tools: [readA, readB], label: 'Read 2 files' },
      partIndex: 0,
    },
  ])
})

test('a completed tool stays visible until the next streaming activity arrives', () => {
  const plan = thought('plan')
  const completed = tool('inspect', 'completed')

  assert.deepEqual(partitionAssistantParts([plan, completed], true), {
    workParts: [completed],
    visibleParts: [],
  })
})

test('a new thought does not hide earlier streaming activity', () => {
  const completed = tool('inspect', 'completed')
  const currentThought = thought('checking the result')

  assert.deepEqual(partitionAssistantParts([completed, currentThought], true), {
    workParts: [completed, currentThought],
    visibleParts: [],
  })
})

test('streaming final text keeps temporary work visible until chat.done', () => {
  const work = [thought('plan'), tool('first', 'completed')]
  const answer = text('Final answer')

  assert.deepEqual(partitionAssistantParts([...work, answer], true), {
    workParts: [work[1]],
    visibleParts: [answer],
  })
})

test('Codex final-answer phase moves prior streaming work into the disclosure immediately', () => {
  const commentary = phasedText('I will inspect the project.', 'commentary')
  const command = tool('inspect', 'completed')
  const answer = phasedText('Final answer', 'final_answer')

  assert.deepEqual(partitionAssistantParts([commentary, command, answer], true), {
    workParts: [commentary, command],
    visibleParts: [answer],
  })
})

test('out-of-order tool updates do not remove earlier streaming content', () => {
  const current = tool('parallel-a', 'in_progress')
  const completed = tool('parallel-b', 'completed')

  assert.deepEqual(partitionAssistantParts([thought('plan'), current, completed], true), {
    workParts: [current, completed],
    visibleParts: [],
  })
})

test('streaming exposes at most the currently active thought indicator', () => {
  const commentary = text('Inspecting the project.')
  const command = tool('inspect', 'completed')
  const currentThought = thought('preparing the next step')

  assert.deepEqual(
    partitionAssistantParts(
      [thought('initial plan'), commentary, thought('reading'), command, currentThought],
      true,
    ),
    {
      workParts: [commentary, command, currentThought],
      visibleParts: [],
    },
  )
})

test('completed messages collapse everything through the last tool', () => {
  const work = [thought('plan'), tool('inspect', 'failed')]
  const answer = text('Recovered answer')

  assert.deepEqual(partitionAssistantParts([...work, answer], false), {
    workParts: work,
    visibleParts: [answer],
  })
})

test('trailing thought belongs to the single worked disclosure', () => {
  const first = thought('plan')
  const command = tool('inspect', 'completed')
  const finalThought = thought('summarize')
  const answer = text('Final answer')

  assert.deepEqual(partitionAssistantParts([first, command, finalThought, answer], false), {
    workParts: [first, command, finalThought],
    visibleParts: [answer],
  })
})

test('thought-only work is folded into worked instead of creating another disclosure', () => {
  const reasoning = thought('reasoning')
  const answer = text('Answer')

  assert.deepEqual(partitionAssistantParts([reasoning, answer], false), {
    workParts: [reasoning],
    visibleParts: [answer],
  })
})

test('a late thought after answer text never hides the answer inside work details', () => {
  const answer = text('DSH-RESUME-OK')
  const lateThought = thought('Reasoning flushed after live text')

  assert.deepEqual(partitionAssistantParts([answer, lateThought], false), {
    workParts: [lateThought],
    visibleParts: [answer],
  })
})

test('answer text after the last tool stays visible when an earlier narration and late thought surround it', () => {
  const intro = text('Checking the files first.')
  const command = tool('ls', 'completed')
  const lateThought = thought('Late reasoning summary')
  const answer = text('Final report')

  assert.deepEqual(partitionAssistantParts([intro, command, lateThought, answer], false), {
    workParts: [intro, command, lateThought],
    visibleParts: [answer],
  })

  // When reasoning trails text that followed the last tool, all post-tool answer text remains visible.
  assert.deepEqual(partitionAssistantParts([command, answer, lateThought], false), {
    workParts: [command, lateThought],
    visibleParts: [answer],
  })
})

test('development server events after a last tool stay hidden alongside late thoughts', () => {
  const server: Part = { type: 'event', kind: 'dev_server', data: { schema_version: 1 } }
  const answer = text('Server is up')
  const lateThought = thought('Trailing thought')

  assert.deepEqual(partitionAssistantParts([answer, server, lateThought], false), {
    workParts: [lateThought],
    visibleParts: [answer],
  })
})

test('completed reasoning summaries stay out of the visible work timeline', () => {
  assert.deepEqual(
    buildWorkTimeline([thought('\n\n**Separating commands**\n\n')], t),
    [],
  )
})

test('only a trailing live reasoning summary becomes a temporary status', () => {
  const planning = thought('\n\n**Planning the inspection**')
  const command = tool('inspect', 'completed')

  assert.equal(latestLiveReasoning([planning], true), planning)
  assert.equal(latestLiveReasoning([planning, event('usage_update')], true), planning)
  assert.equal(latestLiveReasoning([planning, command], true), null)
  assert.equal(latestLiveReasoning([planning], false), null)
})

test('generic thinking is only the empty-state fallback', () => {
  assert.equal(shouldShowThinking([], true), true)
  assert.equal(shouldShowThinking([thought('Planning the inspection')], true), false)
  assert.equal(shouldShowThinking([tool('inspect', 'completed')], true), false)
  assert.equal(shouldShowThinking([text('Checking the project.')], true), false)
  assert.equal(shouldShowThinking([], false), false)
})

test('the latest active semantic tool uses its provider title instead of a generic verb', () => {
  const active: Part = {
    ...tool('validate-dragging', 'in_progress'),
    title: 'Verifying enlarged image dragging',
    kind: 'edit',
  }
  const fallback: Part = { ...tool('opaque-id', 'in_progress'), title: 'opaque-id' }
  const shell: Part = {
    ...tool('shell-command', 'in_progress'),
    title: 'find . -type f | sort',
  }

  assert.equal(liveActivityLabel([active] as Extract<Part, { type: 'tool_call' }>[], 'validate-dragging', t), 'Verifying enlarged image dragging')
  assert.equal(liveActivityLabel([fallback] as Extract<Part, { type: 'tool_call' }>[], 'opaque-id', t), 'Running 1 command')
  assert.equal(liveActivityLabel([shell] as Extract<Part, { type: 'tool_call' }>[], 'shell-command', t), 'Running 1 command')
})

test('tool steps describe each action from its raw input', () => {
  const step = (title: string, kind: string, raw_input?: unknown): Part => ({
    type: 'tool_call', id: `id-${title}`, title, kind, status: 'completed',
    ...(raw_input === undefined ? {} : { raw_input }),
  })

  assert.equal(
    toolStepSummary(step('bash', 'execute', { command: "cd -- '/Users/me/proj' && git status --short && git log --oneline -3" }), t),
    'Ran shell command',
  )
  assert.equal(
    toolStepSummary(step('Bash', 'execute', { command: 'ls -la', description: 'List project files' }), t),
    'Listed files',
  )
  assert.equal(toolStepSummary(step('read', 'read', { path: '/Users/me/proj/src/App.tsx' }), t), 'Read src/App.tsx')
  assert.equal(toolStepSummary(step('Write', 'edit', { file_path: 'package.json' }), t), 'Wrote package.json')
  assert.equal(toolStepSummary(step('edit', 'edit', { path: 'src/main.ts' }), t), 'Edited src/main.ts')
  assert.equal(toolStepSummary(step('grep', 'search', { pattern: 'defineConfig' }), t), 'Searched for “defineConfig”')
  assert.equal(toolStepSummary(step('ls', 'read', { path: '/Users/me/c/shadcn-uniapp' }), t), 'Listed files in ~/c/shadcn-uniapp')
  assert.equal(toolStepSummary(step('ls', 'read', { path: '.' }), t), 'Listed files')
  assert.equal(toolStepSummary(step('find', 'read', { pattern: '*.ts' }), t), 'Found files matching “*.ts”')
  assert.equal(toolStepSummary(step('bash', 'execute', { command: 'pnpm --filter @linksense/ai-adapter test' }), t), 'Ran tests')
  assert.equal(toolStepSummary(step('bash', 'execute', { command: 'pnpm --filter @linksense/desktop-next build' }), t), 'Built project')
  assert.equal(toolStepSummary(step('bash', 'execute', { command: 'pnpm --filter @linksense/desktop-next check' }), t), 'Ran checks')
  assert.equal(toolStepSummary(step('bash', 'execute', { command: "cd /x && find . -name '*.ts'" }), t), 'Found files matching “*.ts”')
  assert.equal(toolStepSummary(step('bash', 'execute', { command: "/bin/zsh -c 'df -h'" }), t), 'Inspected system information')
  assert.equal(toolStepSummary(step('bash', 'execute', { command: 'python3 scripts/check.py' }), t), 'Ran script scripts/check.py')
  assert.equal(toolStepSummary(step('bash', 'execute', { command: "python3 - <<'PY'\nprint('x')\nPY" }), t), 'Ran shell command')
  assert.equal(toolStepSummary(step('bash', 'execute', { command: './custom-tool --flag' }), t), 'Ran shell command')
  assert.equal(toolStepSummary(step('bash', 'execute', { command: 'echo hi; grep foo file' }), t), 'Ran shell command')
  assert.equal(toolStepSummary(step('bash', 'execute', { command: 'cat package.json' }), t), 'Read package.json')
  assert.equal(toolStepSummary(step('bash', 'execute', { command: 'ls -la /Users/me/c/wab-site' }), t), 'Listed files in ~/c/wab-site')
  assert.equal(toolStepSummary(step('bash', 'execute', { command: 'pwd' }), t), 'Checked working directory')
  assert.equal(toolStepSummary(step('bash', 'execute', { command: 'echo hi' }), t), 'Ran shell command')
  assert.equal(toolStepSummary(step('bash', 'execute', {}), t), 'Ran shell command')
  assert.equal(toolStepSummary(step('mcp__linksense_computer__desktop_snapshot', 'other', {}), t), 'Used desktop snapshot')
  assert.equal(toolStepSummary(step('Read Message.tsx', 'read', {}), t), 'Read Message.tsx')
})

test('tool step commands stay available for disclosure and summaries follow the interface language', () => {
  const bash: Part = {
    type: 'tool_call', id: 'cmd', title: 'bash', kind: 'execute', status: 'completed',
    raw_input: { command: 'git diff --stat' },
  }
  assert.equal(toolStepCommand(bash), 'git diff --stat')
  assert.equal(toolStepSummary(bash, zhI18n.t), '查看 git 变更')
  const read: Part = {
    type: 'tool_call', id: 'read', title: 'read', kind: 'read', status: 'completed',
    raw_input: { path: '/Users/me/proj/src/App.tsx' },
  }
  assert.equal(toolStepSummary(read, zhI18n.t), '读取 src/App.tsx')
  assert.equal(toolStepCommand(read), null)
})

test('execution summaries describe only known safe command forms without exposing their arguments', () => {
  const bash = (command: string) => ({
    type: 'tool_call', id: 'cmd', title: 'Bash', kind: 'execute', status: 'in_progress',
    raw_input: { command },
  } as const)
  for (const command of [
    'git push origin feat', 'git diff --output=notes.txt', 'sed -i "s/old/new/" app.ts',
    'git reflog delete HEAD@{1}', 'git reflog expire --all',
    'cat > notes.md\nfixture', 'find . -delete', 'rg --pre write-helper demo',
    'cat README.md && touch notes.md', 'cat "docs\\release notes.md"',
  ]) assert.equal(toolStepSummary(bash(command), t), 'Ran shell command', command)
  assert.equal(toolStepSummary(bash('pnpm --filter test-utils build'), t), 'Built project')
  assert.equal(toolStepSummary(bash('git reflog show'), t), 'Reviewed recent commits')
  assert.equal(toolStepSummary(bash('ls -I PATTERN'), t), 'Listed files')
  assert.equal(toolStepSummary(bash("sed -n '1,4p' app.ts"), t), 'Read app.ts')
  assert.equal(toolStepSummary(bash('cat "docs/release notes.md"'), t), 'Read docs/release notes.md')
  assert.equal(toolStepSummary(bash("cat 'docs/release notes.md'"), t), 'Read docs/release notes.md')
  const privateCommand = bash("DEMO_MARKER='sample value' custom-tool --token 'sample token'")
  assert.equal(liveActivityLabel([privateCommand], 'cmd', t), 'Running 1 command')
  assert.equal(toolStepSummary(privateCommand, t), 'Ran shell command')
  assert.equal(toolStepCommand(privateCommand), 'DEMO_MARKER=[redacted] custom-tool --token [redacted]')
})

test('title-only shell history stays expandable while semantic titles stay intact', () => {
  const part = { type: 'tool_call', id: 'cloud', kind: 'execute', status: 'completed' } as const
  const shell = { ...part, title: 'bash -c "pnpm test"' }
  assert.equal(toolStepSummary(shell, t), 'Ran tests')
  assert.equal(toolStepCommand(shell), shell.title)
  assert.equal(toolStepCommand({ ...part, title: 'git diff --stat' }), 'git diff --stat')
  const semantic = { ...part, title: 'Verify project setup' }
  assert.equal(toolStepSummary(semantic, t), semantic.title)
  assert.equal(toolStepCommand(semantic), null)
  for (const [title, redacted] of [
    ['env DEMO_KEY="sample value" custom-tool', 'env DEMO_KEY=[redacted] custom-tool'],
    ['export DEMO_KEY=demo123', 'export DEMO_KEY=[redacted]'],
    ['cmd /c "set DEMO_KEY=demo123 && my-command"', 'cmd /c "set DEMO_KEY=[redacted] && my-command"'],
    ['cmd /c set "DEMO_KEY=sample value"', 'cmd /c set "DEMO_KEY=[redacted]"'],
  ]) {
    const historical = { ...part, title, status: 'in_progress' }
    assert.equal(liveActivityLabel([historical], 'cloud', t), 'Running 1 command')
    assert.equal(toolStepSummary(historical, t), 'Ran shell command')
    assert.equal(toolStepCommand(historical), redacted)
  }
})

test('completed work summary reports elapsed time instead of step count', () => {
  assert.equal(summarizeWorkDetails(5 * 60_000, false, t), 'Worked for 5m')
  assert.equal(summarizeWorkDetails(4 * 60_000 + 15_000, false, t), 'Worked for 4m 15s')
})

test('streaming work summary reports live elapsed time', () => {
  assert.equal(summarizeWorkDetails(41_000, true, t), 'Working for 41s')
  assert.equal(formatWorkDuration(0, t), '<1s')
  assert.equal(formatWorkDuration(61_900, t), '1m 1s')
})

test('working timer is visible before the first tool or thought arrives', () => {
  assert.equal(shouldShowWorkStatus([], true), true)
  assert.equal(shouldShowWorkStatus([], false), false)
  assert.equal(shouldShowWorkStatus([tool('inspect', 'completed')], false), true)
})

test('only the latest active tool drives the live activity effect', () => {
  const older = tool('older-active', 'in_progress')
  const completed = tool('completed', 'completed')
  const latest = tool('latest-active', 'pending')

  assert.equal(latestActiveToolId([older, completed, latest]), 'latest-active')
  assert.equal(latestActiveToolId([older, completed]), 'older-active')
  assert.equal(latestActiveToolId([completed]), null)
})

test('the latest completed tool keeps the live effect while the agent waits', () => {
  const completed = tool('latest-command', 'completed')

  assert.equal(latestLiveToolId([completed], true), 'latest-command')
  assert.equal(latestLiveToolId([completed, event('usage_update')], true), 'latest-command')
  assert.equal(latestLiveToolId([completed, thought('Reviewing the result')], true), null)
  assert.equal(latestLiveToolId([completed], false), null)
})

test('expanded work preserves chronology and groups only adjacent tools', () => {
  const plan = thought('Planning inspection')
  const readA: Part = { ...tool('Read Message.tsx', 'completed'), kind: 'read' }
  const readB: Part = { ...tool('Read styles.css', 'completed'), kind: 'read' }
  const update = text('The first check is complete.')
  const run: Part = { ...tool('npm test', 'completed'), kind: 'execute' }

  assert.deepEqual(buildWorkTimeline([plan, readA, readB, update, run], t), [
    {
      type: 'activity',
      activity: { kind: 'read', tools: [readA, readB], label: 'Read 2 files' },
      partIndex: 1,
    },
    { type: 'narrative', part: update, partIndex: 3 },
    {
      type: 'activity',
      activity: { kind: 'execute', tools: [run], label: 'Ran 1 command' },
      partIndex: 4,
    },
  ])
})

test('separated tools of the same kind do not jump across narrative updates', () => {
  const first: Part = { ...tool('Read first', 'completed'), kind: 'read' }
  const update = text('Now checking the second file.')
  const second: Part = { ...tool('Read second', 'completed'), kind: 'read' }

  const timeline = buildWorkTimeline([first, update, second], t)
  assert.deepEqual(
    timeline.map((entry) =>
      entry.type === 'activity' ? entry.activity.tools.map((item) => item.id) : entry.part.text,
    ),
    [['Read first'], 'Now checking the second file.', ['Read second']],
  )
})

test('mixed activity groups use concise Codex-style summaries', () => {
  const readA: Part = { ...tool('Read Message.tsx', 'completed'), kind: 'read' }
  const readB: Part = { ...tool('Read styles.css', 'completed'), kind: 'read' }
  const run: Part = { ...tool('python3 check.py', 'completed'), kind: 'execute' }

  assert.equal(
    describeToolGroup([readA, readB, run], t),
    'Read 2 files, ran 1 command',
  )
})

test('activity and work summaries follow the active interface language', () => {
  const readA: Part = { ...tool('Read Message.tsx', 'completed'), kind: 'read' }
  const readB: Part = { ...tool('Read styles.css', 'completed'), kind: 'read' }
  const run: Part = { ...tool('python3 check.py', 'completed'), kind: 'execute' }

  assert.equal(
    describeToolGroup([readA, readB, run], zhI18n.t),
    '已读取 2 个文件，已运行 1 个命令',
  )
  assert.equal(
    summarizeWorkDetails(5 * 60_000, false, zhI18n.t),
    '已处理，用时 5 分',
  )
})

test('compaction is identified from ACP metadata instead of its display title', () => {
  const part: Part = {
    ...tool('opaque-title', 'in_progress'),
    title: 'Anything',
    kind: 'other',
    _meta: { contextCompaction: { trigger: 'automatic' } },
  }

  assert.equal(isContextCompaction(part), true)
})

test('compaction has dedicated in-progress and completed activity states', () => {
  const compacting = compaction('in_progress')
  const compacted = compaction('completed')

  assert.deepEqual(buildWorkTimeline([compacting, compacted], t), [
    {
      type: 'activity',
      activity: {
        kind: 'compaction',
        tools: [compacting],
        label: 'Context automatically compacting',
      },
      partIndex: 0,
    },
    {
      type: 'activity',
      activity: {
        kind: 'compaction',
        tools: [compacted],
        label: 'Context automatically compacted',
      },
      partIndex: 1,
    },
  ])
})

test('streaming reveal advances in bounded visual steps and catches up', () => {
  const target = 'abcdefghijklmnopqrstuvwxyz'.repeat(20)
  const first = streamingRevealStep('', target)
  assert.ok(first.length > 0)
  assert.ok(first.length < target.length)
  assert.ok(target.startsWith(first))

  let current = first
  for (let frame = 0; frame < 100 && current !== target; frame += 1) {
    current = streamingRevealStep(current, target)
  }
  assert.equal(current, target)
})

test('streaming Markdown stabilizes complete blocks but not unfinished code fences', () => {
  assert.deepEqual(splitStableStreamingText('First paragraph.\n\nStill typing'), {
    stable: 'First paragraph.\n\n',
    tail: 'Still typing',
  })
  assert.deepEqual(splitStableStreamingText('```ts\nconst value = 1\n\nmore'), {
    stable: '',
    tail: '```ts\nconst value = 1\n\nmore',
  })
})

test('a streaming text part starts from an empty visual buffer even after IPC batching', () => {
  const batchedFirstRender = 'A complete paragraph arrived before React committed.'
  assert.equal(initialStreamingText(batchedFirstRender, true), '')
  assert.equal(initialStreamingText(batchedFirstRender, false), batchedFirstRender)
})

test('cancelling a streaming frame releases the scheduler for Strict Mode effect replay', () => {
  const frame = { current: 42 as number | null }
  const cancelled: number[] = []

  cancelStreamingFrame(frame, (id) => cancelled.push(id))

  assert.deepEqual(cancelled, [42])
  assert.equal(frame.current, null)
})

test('an in-progress tool replaces the generic thinking indicator', () => {
  assert.equal(hasActiveTool([thought('planning')]), false)
  assert.equal(hasActiveTool([tool('inspect', 'completed')]), false)
  assert.equal(hasActiveTool([tool('inspect', 'in_progress')]), true)
  assert.equal(hasActiveTool([tool('inspect', 'pending')]), true)
})

test('finished replies settle tool calls whose terminal update never arrived', () => {
  const stale = tool('stale-shell', 'in_progress')
  const pending: Part = { ...tool('stale-read', 'pending'), kind: 'read' }
  const completed = tool('done-shell', 'completed')
  const parts: Part[] = [stale, pending, completed]

  assert.equal(settleFinishedToolParts(parts, 'streaming'), parts)
  assert.deepEqual(
    settleFinishedToolParts(parts, 'done').map(part => part.type === 'tool_call' ? part.status : null),
    ['completed', 'completed', 'completed'],
  )
  assert.equal((settleFinishedToolParts(parts, 'done')[0] as Extract<Part, { type: 'tool_call' }>).id, 'stale-shell')
  assert.deepEqual(
    settleFinishedToolParts(parts, 'cancelled').map(part => part.type === 'tool_call' ? part.status : null),
    ['cancelled', 'cancelled', 'completed'],
  )
  assert.deepEqual(
    settleFinishedToolParts(parts, 'error').map(part => part.type === 'tool_call' ? part.status : null),
    ['failed', 'failed', 'completed'],
  )
  assert.equal(hasActiveTool(settleFinishedToolParts(parts, 'done')), false)
})

test('batched Markdown catches up within eight frames without splitting Unicode or replaying replacements', () => {
  for (const size of [40, 520, 12_000, 80_000]) {
    const target = '🟢进度'.repeat(size / 4)
    let frame = ''
    for (let i = 0; i < 8; ++i) {
      frame = streamingRevealStep(frame, target)
      assert.ok(frame.isWellFormed() && target.startsWith(frame))
    }
    assert.equal(frame.length, target.length)
  }
  assert.equal(streamingRevealStep('partial', 'corrected'), 'corrected')
})

test('a shorter code fence inside a sample cannot break a streaming block', () => {
  const tail = '\x60\x60\x60\x60md\n\x60\x60\x60js\n\nlet a = 2'
  assert.deepEqual(splitStableStreamingText('Intro\n\n' + tail), { stable: 'Intro\n\n', tail })
})

test('final-answer boundaries survive completion, even without a tool between phases', () => {
  const intro = phasedText('Inspecting the files', 'commentary')
  const result = phasedText('Report', 'final_answer')
  assert.deepEqual(partitionAssistantParts([intro, result], false), { workParts: [intro], visibleParts: [result] })
})

test('a terminal error remains visible even if provider events follow it', () => {
  const error: Part = { type: 'error', message: 'Stopped' }
  const command = tool('file', 'failed')
  assert.deepEqual(partitionAssistantParts([error, command], false), { workParts: [command], visibleParts: [error] })
})


test('collapsed reasoning preview keeps only the latest non-empty line', () => {
  assert.equal(latestReasoningLine('first line\n  second line  \n'), 'second line')
  assert.equal(latestReasoningLine('single line'), 'single line')
  assert.equal(latestReasoningLine('   \n\n'), '')
})


test('steered guidance is split from the original user message', () => {
  const image: Part = { type: 'image', mime_type: 'image/png', data: 'AA==' }
  const result = splitUserMessageText([
    { type: 'text', text: 'Initial request' },
    image,
    { type: 'text', text: '\n\nFirst follow-up', _meta: { steer: true } },
    { type: 'text', text: '\n\nSecond follow-up', _meta: { steer: true } },
  ])
  assert.equal(result.text, 'Initial request')
  assert.deepEqual(result.steers, [
    { partIndex: 2, text: 'First follow-up' },
    { partIndex: 3, text: 'Second follow-up' },
  ])
})
