// Exercise the actual Electron picker, Core and a pinned local Codex without submitting a turn.
/* global window, localStorage, document */
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixtureCodex } from './fixture-codex.mjs'
import { _electron } from 'playwright'

const require = createRequire(import.meta.url)
const root = join(import.meta.dirname, '..')

async function exercise(count) {
  const dataDir = await mkdtemp(join(tmpdir(), 'linksense-model-picker-'))
  const cli = join(dataDir, 'cli')
  const env = { ...process.env, LINKSENSE_DATA_DIR: dataDir, CODEX_HOME: cli, CLAUDE_CONFIG_DIR: join(dataDir, 'claude') }
  env.LINKSENSE_CODEX_BIN = fixtureCodex
  delete env.ELECTRON_RUN_AS_NODE
  delete env.ELECTRON_RENDERER_URL
  delete env.LINKSENSE_CORE_BIN
  let app
  try {
    await mkdir(cli)
    app = await _electron.launch({ executablePath: require('electron'), args: [root], env })
    const page = await app.firstWindow()
    page.setDefaultTimeout(15000)
    const errors = []
    page.on('pageerror', e => errors.push(e.name))
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setContentSize(900, 700))
    await page.locator('.task-welcome').waitFor()
    const models = Array.from({ length: count }, (_, i) => ({
      id: 'fixture-' + i, name: i === 2 ? 'Extended-'.repeat(8) + i : 'Workspace ' + i,
    }))
    if (count) {
      await page.evaluate(async choices => {
        await window.linksense.saveModelProviders({
          activeId: 'fixture', followServerModel: false,
          providers: [{ id: 'fixture', name: 'Fixture', baseUrl: 'http://127.0.0.1:1/v1',
            defaultModel: choices[0].id, models: choices }],
        })
      }, models)
    }
    await page.evaluate(() => localStorage.setItem('linksense.language', 'en-US'))
    await page.reload()
    const draft = page.locator('.composer-area .composer-command-input [role="textbox"]')
    await draft.fill('Keep this unsent draft')
    const trigger = page.locator('.pill-model')
    if (count) await trigger.filter({ hasText: models[0].name }).waitFor()
    else await trigger.locator('.mp-level').waitFor({ state: 'attached' })
    const selection = await trigger.getAttribute('aria-label')
    const triggerSize = () => trigger.evaluate(button => {
      const style = getComputedStyle(button)
      return {
        width: button.getBoundingClientRect().width,
        height: button.getBoundingClientRect().height,
        paddingLeft: style.paddingLeft,
        paddingRight: style.paddingRight,
        gap: style.gap,
      }
    })
    const restingSize = await triggerSize()
    await trigger.hover()
    assert.deepEqual(await triggerSize(), restingSize, 'Hovering the model control keeps its compact size')
    const effortShortcut = 'ControlOrMeta+Shift+e'
    await trigger.click()
    const panel = page.locator('.mp')
    const rows = panel.locator('.mp-model-list button')
    await panel.waitFor()
    await rows.filter({ has: page.locator('.popover-item-check') }).first().waitFor()
    assert.deepEqual(await triggerSize(), restingSize, 'Opening the model picker keeps its compact size')
    assert.equal(await trigger.getAttribute('aria-label'), selection, 'opening the picker preserves the active model and effort')
    assert.equal(await rows.filter({ has: page.locator('.popover-item-check') }).count(), 1)
    if (count) assert.equal(await rows.count(), count + 1)
    const search = panel.getByRole('searchbox')
    if (count === 1) {
      assert.equal(await search.count(), 0)
      assert.equal(await panel.locator('.mp-effort-trigger').count(), 0)
      assert.equal(await panel.locator('.mp-note').count(), 0)
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })
      assert.ok(await trigger.evaluate(button => button === document.activeElement))
      assert.doesNotMatch(await trigger.getAttribute('aria-keyshortcuts'), /Shift\+E/)
      await page.keyboard.press(effortShortcut)
      assert.equal(await trigger.getAttribute('aria-expanded'), 'false')
      await trigger.click()
      await panel.locator('.mp-manage').click()
      await page.locator('#settings-panel-models').waitFor()
      await writeFile(join(cli, 'config.toml'), 'broken = [')
      await page.locator('.settings-category-list').getByRole('button', { name: 'Device & permissions', exact: true }).click()
      const codex = page.locator('.provider-row').filter({ hasText: 'Codex' })
      await codex.getByRole('switch').waitFor()
      await page.locator('.settings-rescan').click()
      await page.locator('.settings-rescan[aria-busy=false]').waitFor()
      assert.equal(await codex.locator('.provider-diagnostic').count(), 0, 'Shared models bypass invalid native configuration')
      await page.locator('.sidebar-back-to-app').click()
      await trigger.filter({ hasText: models[0].name }).waitFor()
    } else if (count > 1) {
      assert.ok(await search.evaluate(input => document.activeElement === input))
      const searchField = await panel.locator('.project-search').evaluate(element => ({
        borderWidth: getComputedStyle(element).borderTopWidth,
        borderColor: getComputedStyle(element).borderTopColor,
        shadow: getComputedStyle(element).boxShadow,
      }))
      assert.equal(searchField.borderWidth, '1px', 'Model search keeps a visible field border')
      assert.notEqual(searchField.borderColor, 'rgba(0, 0, 0, 0)')
      assert.notEqual(searchField.shadow, 'none', 'Focused model search has a visible focus ring')
      assert.ok(await panel.evaluate(node => node.scrollWidth === node.clientWidth))
      await search.fill('unlisted')
      assert.equal(await rows.count(), 0)
      await panel.getByRole('status').waitFor()
      await search.fill('FIXTURE-2')
      assert.equal(await rows.count(), 1)
      await page.keyboard.press('ArrowDown')
      assert.ok(await rows.first().evaluate(button => button === document.activeElement))
      await page.keyboard.press('Enter')
      await panel.waitFor({ state: 'hidden' })
      await trigger.filter({ hasText: models[2].name }).waitFor()
      await trigger.click()
      await panel.waitFor()
      assert.equal(await search.inputValue(), '')
      assert.equal(await rows.filter({ hasText: models[2].name }).getAttribute('aria-pressed'), 'true')
      await search.fill('fixture-8')
      await search.press('Enter')
      await trigger.filter({ hasText: models[8].name }).waitFor()
      await trigger.click()
      await page.waitForFunction(() => {
        const row = document.querySelector('.mp-model-list button[aria-pressed=true]')
        if (!row) return false
        const bounds = row.parentElement.getBoundingClientRect()
        const { top, bottom } = row.getBoundingClientRect()
        return top >= bounds.top - 1 && bottom <= bounds.bottom + 1
      }, undefined, { timeout: 2000 })
      await page.locator('.task-welcome').click({ position: { x: 3, y: 3 } })
      await panel.waitFor({ state: 'hidden' })
    } else {
      const effortMenu = page.getByRole('menu', { name: 'Reasoning effort', exact: true })
      await panel.locator('.mp-effort-trigger').waitFor({ timeout: 3000 })
      const compactControls = await panel.evaluate(node => {
        const effort = node.querySelector('.mp-effort-trigger')
        const manage = node.querySelector('.mp-manage')
        const separator = effort?.nextElementSibling
        return {
          effortHeight: effort.getBoundingClientRect().height,
          effortPadding: getComputedStyle(effort).paddingTop,
          manageHeight: manage?.getBoundingClientRect().height,
          managePadding: manage ? getComputedStyle(manage).paddingTop : undefined,
          separatorMargin: separator?.matches('.popover-separator') ? getComputedStyle(separator).marginTop : undefined,
        }
      })
      assert.equal(compactControls.effortHeight, 28)
      assert.equal(compactControls.effortPadding, '3px')
      if (compactControls.manageHeight !== undefined) {
        assert.equal(compactControls.manageHeight, 28)
        assert.equal(compactControls.managePadding, '3px')
        assert.equal(compactControls.separatorMargin, '3px')
      }
      const focusEffort = async () => {
        await page.keyboard.press(effortShortcut)
        await effortMenu.waitFor()
      }
      await focusEffort()
      assert.equal(await effortMenu.getByRole('menuitemradio', { checked: true }).count(), 1)
      if (process.env.LINKSENSE_GUI_EVIDENCE) {
        await page.screenshot({ path: join(process.env.LINKSENSE_GUI_EVIDENCE, 'model-effort.png') })
      }
      await page.keyboard.press('Escape')
      await effortMenu.waitFor({ state: 'hidden' })
      assert.ok(await panel.isVisible())
      await focusEffort()
      const next = effortMenu.getByRole('menuitemradio', { checked: false }).first()
      const changed = await next.locator('.popover-item-label').textContent()
      await next.press('Enter')
      await panel.waitFor({ state: 'hidden' })
      await trigger.locator('.mp-level').filter({ hasText: changed }).waitFor({ state: 'attached' })
      assert.ok((await trigger.getAttribute('aria-label')).includes(changed))
      await draft.focus()
      await focusEffort()
      assert.equal(await effortMenu.getByRole('menuitemradio', { checked: true }).locator('.popover-item-label').textContent(), changed)
      await page.keyboard.press('Escape')
      await effortMenu.waitFor({ state: 'hidden' })
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })
      const configure = model => writeFile(join(cli, 'config.toml'),
        'openai_base_url="http://127.0.0.1:1/v1"\nmodel=' + JSON.stringify(model) + '\n')
      await configure('team/initial')
      await page.locator('.sidebar-settings-trigger').click()
      const nav = page.locator('.settings-category-list')
      await nav.getByRole('button', { name: 'Models', exact: true }).click()
      await page.locator('.settings-provider-current').filter({ hasText: 'team/initial' }).waitFor()
      await configure('team/changed')
      await nav.getByRole('button', { name: 'Device & permissions', exact: true }).click()
      await page.locator('.provider-row').filter({ hasText: 'team/changed' }).waitFor()
      await page.locator('.settings-rescan').click()
      await page.locator('.sidebar-back-to-app').click()
      await trigger.filter({ hasText: 'team/changed' }).waitFor()
      await trigger.click()
      await rows.filter({ hasText: 'team/changed' }).waitFor()
      assert.equal(await rows.count(), 1, 'A private endpoint must not list unrelated built-in models')
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })

      await writeFile(join(cli, 'config.toml'), 'broken = [')
      await page.locator('.sidebar-settings-trigger').click()
      await nav.getByRole('button', { name: 'Device & permissions', exact: true }).click()
      const codex = page.locator('.provider-row').filter({ hasText: 'Codex' })
      await codex.getByRole('alert').filter({ hasText: 'The local model configuration could not be read.' }).waitFor()
      await app.evaluate(({ shell }) => {
        shell.showItemInFolder = file => { globalThis.revealedModelConfig = file }
      })
      await codex.getByRole('button', { name: 'Show config file for Codex', exact: true }).click()
      assert.equal(await app.evaluate(() => globalThis.revealedModelConfig), join(cli, 'config.toml'))
      await page.locator('.settings-rescan').click()
      await page.locator('.settings-rescan[aria-busy=false]').waitFor()
      await page.locator('.sidebar-back-to-app').click()
      const issue = page.locator('.composer-hint[role=alert]').filter({ hasText: 'The local model configuration could not be read.' })
      await issue.waitFor()
      assert.ok(await page.locator('.composer-area .send').isDisabled())
      await issue.getByRole('button', { name: 'Show config file', exact: true }).waitFor()
      await configure('team/repaired')
      await issue.getByRole('button', { name: 'Reconnect', exact: true }).click()
      await trigger.filter({ hasText: 'team/repaired' }).waitFor()
      await issue.waitFor({ state: 'hidden' })
    }
    assert.equal(await draft.innerText(), 'Keep this unsent draft')
    assert.deepEqual(errors, [])
    console.log('Model menu passed', count || 'native')
  } finally {
    await app?.close()
    await rm(dataDir, { recursive: true, force: true })
  }
}

for (const count of [1, 9, 0]) await exercise(count)
