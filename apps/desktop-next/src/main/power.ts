import { powerSaveBlocker } from 'electron'
import { createPowerLifecycle, type PowerLifecycle } from './power-core'

export type { PowerLifecycle } from './power-core'

export function createSystemPowerLifecycle(): PowerLifecycle {
  return createPowerLifecycle(
    () => powerSaveBlocker.start('prevent-app-suspension'),
    id => powerSaveBlocker.stop(id),
  )
}
