import assert from 'node:assert/strict'
import { supportedLocales } from '../src/main/locale.ts'
import { quitPrompt } from '../src/main/quit.ts'

/** Only the isolated automation process consents to stopping a fixture turn. */
export async function closeSmokeApp(application) {
  if (!application) return
  const child = application.process()
  let timer
  try {
    await Promise.race([
      (async () => {
        if (child.exitCode !== null || child.signalCode !== null) return
        await application.evaluate(({ dialog }, prompts) => {
          const show = dialog.showMessageBox.bind(dialog)
          dialog.showMessageBox = (...args) => {
            const options = args.at(-1)
            if (prompts.some(prompt => options?.message === prompt.message && options.buttons?.[1] === prompt.quit)) {
              return Promise.resolve({ response: 1, checkboxChecked: false })
            }
            return show(...args)
          }
        }, supportedLocales.map(quitPrompt))
        await application.close()
      })(),
      new Promise((_, reject) => {
        // The timeout is a failed acceptance, even if the fixture process has to be killed.
        timer = setTimeout(() => {
          const message = 'Electron smoke app timed out during quit cleanup'
          try {
            if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
            reject(new Error(message))
          } catch (cause) {
            reject(new Error(message, { cause }))
          }
        }, 15_000)
      }),
    ])
    assert.equal(child.signalCode, null, 'Electron smoke app was terminated by a signal')
    assert.equal(child.exitCode, 0, 'Electron smoke app exited unsuccessfully')
  } finally {
    clearTimeout(timer)
  }
}
