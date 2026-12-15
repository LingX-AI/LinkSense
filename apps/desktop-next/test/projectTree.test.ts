import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { type TestContext } from 'node:test'
import { listProjectDirectory } from '../src/main/project-tree.ts'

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
