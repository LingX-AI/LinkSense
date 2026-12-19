import assert from 'node:assert/strict'
import test from 'node:test'
import { windowsCoreArtifacts, windowsCoreCommand } from '../scripts/build-core-win.mjs'
import { computerRuntimeArtifact, computerRuntimeExecutables } from '../scripts/prepare-computer-runtime.mjs'

test('Windows Core uses cargo-xwin only when the host is not Windows', () => {
  assert.deepEqual(windowsCoreCommand('darwin'), ['xwin', 'build'])
  assert.deepEqual(windowsCoreCommand('linux'), ['xwin', 'build'])
  assert.deepEqual(windowsCoreCommand('win32'), ['build'])
})

test('Windows Core stages the x64 MSVC artifact where Windows packaging reads it', () => {
  const artifacts = windowsCoreArtifacts('/repo/apps/desktop-next')
  assert.match(artifacts.built, /x86_64-pc-windows-msvc[\\/]release[\\/]linksense-core\.exe$/)
  assert.match(artifacts.packaged, /[\\/]core[\\/]target[\\/]release[\\/]linksense-core\.exe$/)
})

test('Windows packaging downloads the Windows x64 Computer Use runtime only', () => {
  assert.equal(computerRuntimeArtifact('win32', 'x64')?.sha256,
    'd06458d3780ff3e39816940d863e3e81cb3b5150ce35d9da482b36f0f832dcad')
  assert.deepEqual(computerRuntimeExecutables('win32'), ['agent-desktop.exe'])
  assert.deepEqual(computerRuntimeExecutables('darwin'), ['agent-desktop', 'agent-desktop-macos-helper'])
})
