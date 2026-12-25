import type { Application } from '@linksense/shared'

/** Only display data and launch eligibility cross the renderer boundary. */
export interface LinkSenseApplication {
  id: string
  kind: Application['kind']
  name: string
  ownerName: string
  isOwner: boolean
  description: string | null
  state: 'ready' | 'setup' | 'notInstalled' | 'disabled' | 'unavailable' | 'publicKnowledge'
}
