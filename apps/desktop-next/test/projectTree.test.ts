import assert from 'node:assert/strict'
import { link, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { listProjectDirectory, searchProjectFiles, sideChatReferences } from '../src/main/project-tree.ts'

const unavailable = { message: 'PROJECT_DIRECTORY_UNAVAILABLE' }

async function project(t: TestContext) {
  const base = await mkdtemp(path.join(tmpdir(), 'linksense-directory-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const cwd = path.join(base, 'project')
  await mkdir(cwd)
  const context = { task_id: 'local-id', project_id: 'project-id', cwd }
  const list = (directory: unknown) => listProjectDirectory(context.task_id, directory, async (method, params) => {
    assert.equal(method, 'task.context')
    assert.deepEqual(params, { task_id: context.task_id })
    return context
  })
  return { base, cwd, context, list }
}

test('lists one level at a time with relative paths, directories first and the local branch', async t => {
  const { cwd, list } = await project(t)
  for (const name of ['src', '.git', 'node_modules', 'dist', 'build', 'cache']) await mkdir(path.join(cwd, name))
  await writeFile(path.join(cwd, '.git', 'HEAD'), 'ref: refs/heads/feature/source-tree\r\n')
  await writeFile(path.join(cwd, '.env'), 'hidden')
  await writeFile(path.join(cwd, 'README.md'), '')
  await writeFile(path.join(cwd, 'app.ts'), '')
  await writeFile(path.join(cwd, 'src', '测试 file.tsx'), '')
  assert.deepEqual(await list(''), {
    entries: [
      { name: 'src', path: 'src', directory: true },
      { name: 'app.ts', path: 'app.ts', directory: false },
      { name: 'README.md', path: 'README.md', directory: false },
    ],
    truncated: false,
    branch: 'feature/source-tree',
  })
  assert.deepEqual((await list('src')).entries, [
    { name: '测试 file.tsx', path: 'src/测试 file.tsx', directory: false },
  ])
  await assert.rejects(list('app.ts'), unavailable)
  await assert.rejects(list('missing'), unavailable)
})

test('requires a matching project task and redacts host and core failures', async t => {
  const { context, cwd } = await project(t)
  for (const invalid of [null, { cwd, task_id: context.task_id }, { ...context, project_id: null },
    { ...context, project_id: '' }, { ...context, project_id: ' ' }, { ...context, project_id: 5 },
    { ...context, task_id: 'another' }, { ...context, cwd: '.' }]) {
    await assert.rejects(listProjectDirectory(context.task_id, '', async () => invalid), unavailable)
  }
  await assert.rejects(listProjectDirectory('unknown', '', async () => { throw new Error(cwd) }), unavailable)
})

test('denies invalid, hidden and generated directories before looking up a task', async () => {
  let requests = 0
  const request = async () => { requests++; return null }
  for (const name of [null, 1, {}, '..', '.', 'src/../private', '/tmp', 'src//test', 'src/', 'src/\0',
    'C:/secrets', 'c:secrets', 'src\\..\\outside', '\\\\server\\share', 'src/nul.txt', 'node_modules /src',
    '.git', 'src/.env', 'src/.cache', 'Node_Modules/dep', 'src/dist', 'src/build/data', 'cache', 'a/'.repeat(5000)]) {
    await assert.rejects(listProjectDirectory('local-id', name, request), unavailable)
  }
  for (const task of [null, {}, '', ' ']) await assert.rejects(listProjectDirectory(task, '', request), unavailable)
  assert.equal(requests, 0)
})

test('rejects redirected directories and does not expose symlinks or an external HEAD', async t => {
  const { base, cwd, list } = await project(t)
  await mkdir(path.join(base, 'outside', 'child'), { recursive: true })
  await writeFile(path.join(base, 'outside', 'HEAD'), 'ref: refs/heads/private\n')
  await symlink(path.join(base, 'outside'), path.join(cwd, 'link'), 'junction')
  await symlink(cwd, path.join(cwd, 'self'), 'junction')
  await symlink(path.join(base, 'outside'), path.join(cwd, '.git'), 'junction')
  assert.deepEqual(await list(''), { entries: [], branch: null, truncated: false })
  await assert.rejects(list('link'), unavailable)
  await assert.rejects(list('link/child'), unavailable)
  await assert.rejects(list('self'), unavailable)
  await rm(path.join(cwd, '.git'))
  await mkdir(path.join(cwd, '.git'))
  await symlink(path.join(base, 'outside', 'HEAD'), path.join(cwd, '.git', 'HEAD'))
  assert.equal((await list('')).branch, null)
})

test('non-branch or oversized HEAD is omitted and large folders are bounded', async t => {
  const { cwd, list } = await project(t)
  await mkdir(path.join(cwd, '.git'))
  for (const value of ['a'.repeat(40), 'ref: refs/heads/main\nextra', 'ref: refs/heads/' + 'a'.repeat(1024)]) {
    await writeFile(path.join(cwd, '.git', 'HEAD'), value)
    assert.equal((await list('')).branch, null)
  }
  await Promise.all(Array.from({ length: 201 }, (_, i) => writeFile(path.join(cwd, 'file-' + i), '')))
  const result = await list('')
  assert.equal(result.entries.length, 200)
  assert.equal(result.truncated, true)
})

test('searches visible workspace files for mention autocomplete without following links', async t => {
  const { base, cwd, context } = await project(t)
  await mkdir(path.join(cwd, 'src', 'nested'), { recursive: true })
  await writeFile(path.join(cwd, 'src', 'nested', 'qq.com.ts'), '')
  await writeFile(path.join(cwd, 'README.md'), '')
  await mkdir(path.join(base, 'outside'))
  await writeFile(path.join(base, 'outside', 'secret.ts'), '')
  await symlink(path.join(base, 'outside'), path.join(cwd, 'linked'), 'junction')
  const search = (query: unknown) => searchProjectFiles(context.task_id, query, async (method, params) => {
    assert.equal(method, 'task.context')
    assert.deepEqual(params, { task_id: context.task_id })
    return context
  })
  assert.deepEqual(await search('qq.com'), [{ name: 'qq.com.ts', path: 'src/nested/qq.com.ts', directory: false }])
  assert.deepEqual((await search('')).map(item => item.path), ['src', 'README.md'])
  assert.deepEqual((await search('src/')).map(item => item.path), ['src/nested'])
  assert.deepEqual((await search('src/nested/')).map(item => item.path), ['src/nested/qq.com.ts'])
  assert.deepEqual(await search('src/nested/nested'), [], 'the directory name cannot match a child')
  assert.deepEqual(await search('src/qq'), [], 'only a plain name searches recursively')
  assert.deepEqual(await search('/'), [])
  for (const query of ['src//', '../', 'src/../outside/', 'src/.git/', 'src\\nested/', 'node_modules/']) {
    assert.deepEqual(await search(query), [], query)
  }
  await assert.rejects(search('linked/'), { message: 'PROJECT_FILES_UNAVAILABLE' })
  assert.deepEqual(await search('../private'), [])
})

test('cancels an obsolete mention scan before reading the workspace', async t => {
  const { context } = await project(t)
  let requests = 0
  const result = await searchProjectFiles(context.task_id, '', async () => {
    requests++
    return context
  }, () => true)
  assert.deepEqual(result, [])
  assert.equal(requests, 0)
})

test('folder completion goes directly to the requested level, including deep paths with spaces', async t => {
  const { cwd, context } = await project(t)
  const folder = 'docs and notes/' + 'level/'.repeat(9)
  await mkdir(path.join(cwd, folder), { recursive: true })
  await writeFile(path.join(cwd, folder, '测试 file.md'), '')
  await writeFile(path.join(cwd, folder, '.hidden'), '')
  const result = await searchProjectFiles(context.task_id, folder + 'md', async () => ({ ...context, project_id: null }))
  assert.deepEqual(result.map(item => item.path), [folder + '测试 file.md'])
})

test('side chat reads just the selected text and one level of a selected directory in its parent task', async t => {
  const { cwd, context } = await project(t)
  await mkdir(path.join(cwd, 'docs', 'sub'), { recursive: true })
  await writeFile(path.join(cwd, 'docs', '测试 file.md'), 'selected text')
  await writeFile(path.join(cwd, 'docs', 'sub', 'untouched'), 'never read recursively')
  await writeFile(path.join(cwd, 'docs', '.env'), 'never returned')
  const resolve = async () => ({ ...context, project_id: null })
  const question = '看 @docs/ @docs/测试 file.md @docs/sub/untouched'
  const selected = [{ from: 2, to: 8 }, { from: 9, to: question.indexOf(' @docs/sub') }]
  const get = (mentions = selected) => sideChatReferences({ taskId: context.task_id, question, mentions }, resolve)
  assert.deepEqual(await get(), [
    { path: 'docs/', entries: ['sub/', '测试 file.md'], truncated: false },
    { path: 'docs/测试 file.md', text: 'selected text', truncated: false },
  ])
  assert.deepEqual(await get([]), [])
  await assert.rejects(sideChatReferences({ taskId: 'another', question, mentions: selected }, resolve))
})

test('side chat excludes traversal, links, binary data and hidden entries and bounds the total prompt', async t => {
  const { cwd, base, context } = await project(t)
  await writeFile(path.join(base, 'private.txt'), 'outside')
  await writeFile(path.join(cwd, '.hidden'), 'outside')
  await link(path.join(base, 'private.txt'), path.join(cwd, 'alias'))
  await symlink(base, path.join(cwd, 'linked'), 'junction')
  await writeFile(path.join(cwd, 'bytes'), Buffer.from([0, 12, 35]))
  await writeFile(path.join(cwd, 'invalid'), Buffer.from([255, 255]))
  const read = (paths: string[]) => {
    let question = ''
    const mentions = paths.map(name => {
      const from = question.length
      question += '@' + name + ' '
      return { from, to: question.length - 1 }
    })
    return sideChatReferences({ taskId: context.task_id, question, mentions }, async () => context)
  }
  for (const name of ['../private.txt', '/private.txt', '.hidden', 'linked/private.txt', 'alias', 'bytes', 'invalid', 'missing']) {
    assert.deepEqual(await read([name]), [{ path: name, unavailable: true }])
  }
  const names = ['big1', 'big2', 'big3', 'big4']
  for (const name of names) await writeFile(path.join(cwd, name), '长'.repeat(30000))
  const results = await read([...names, 'big1'])
  assert.ok('text' in results[0] && results[0].truncated && !results[0].text.includes('�'))
  assert.ok(Buffer.byteLength(JSON.stringify(results)) <= 48 * 1024)
  assert.equal(results.filter(result => result.path === 'big1').length, 1)
  assert.ok(results[3] && 'text' in results[3] && results[3].truncated && results[3].text.length > 0)
  assert.deepEqual(await sideChatReferences({ taskId: context.task_id, question: ' big1',
    mentions: [{ from: 0, to: 5 }] }, async () => context), [])
})
