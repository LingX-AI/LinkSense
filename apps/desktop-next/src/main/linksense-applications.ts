import {
  applicationConversationSchema,
  applicationDistributionSummarySchema,
  applicationSchema,
} from '@linksense/shared'
import { z } from 'zod'

import type { LinkSenseApplication } from '../shared/applications'
import {
  linkSenseAccountScope,
  LinkSenseSessionExpiredError,
  type LinkSenseAuthClient,
} from './linksense-auth.ts'
import { ensureOk } from './linksense-http.ts'

const application = applicationSchema.pick({
  id: true, name: true, owner: true, description: true, kind: true,
  status: true, is_owner: true, dependencies_available: true,
}).strip()
const distribution = z.object({
  application_id: applicationDistributionSummarySchema.shape.application_id,
  usage_modes: applicationDistributionSummarySchema.shape.usage_modes,
  installation: z.object({ setup_required: z.boolean() }).nullable(),
  service_installation: z.object({ installed_version_id: z.uuid().nullable() }).nullish(),
})
const catalogResponse = z.object({ data: z.object({ items: z.array(application) }) })
const distributionResponse = z.object({ data: z.object({ items: z.array(distribution) }) })
const startResponse = z.object({ data: applicationConversationSchema })

// Match the Applications panel's direct service rules. A copy or a published
// version alone is not a runtime installation.
function launchState(
  app: z.infer<typeof application>,
  access: z.infer<typeof distribution> | undefined,
): LinkSenseApplication['state'] {
  if (app.kind === 'public_knowledge') return app.is_owner ? 'publicKnowledge' : 'unavailable'
  if (access?.installation?.setup_required) return 'setup'
  if (app.status !== 'active') return 'disabled'
  if (!app.dependencies_available) return 'unavailable'
  if (!access?.service_installation?.installed_version_id ||
      (!app.is_owner && !access.usage_modes.includes('service'))) return 'notInstalled'
  return 'ready'
}

type ApplicationSession = Pick<LinkSenseAuthClient, 'status' | 'authorizedRequest'>

export class LinkSenseApplicationsClient {
  private readonly auth: ApplicationSession

  constructor(auth: ApplicationSession) {
    this.auth = auth
  }

  private activeScope(expected: unknown): string {
    // An expired access token retains its account identity. authorizedRequest
    // refreshes it and checks the scope again before any request is sent.
    const scope = linkSenseAccountScope(this.auth.status())
    if (!scope || scope !== expected) throw new LinkSenseSessionExpiredError()
    return scope
  }

  async list(accountScope: unknown): Promise<LinkSenseApplication[]> {
    const scope = this.activeScope(accountScope)
    const signal = AbortSignal.timeout(15_000)
    const [catalog, releases] = await Promise.all([
      this.auth.authorizedRequest('/api/v1/applications?scope=all&limit=200', { signal }, scope)
        .then(ensureOk).then(body => catalogResponse.parse(body).data.items),
      this.auth.authorizedRequest('/api/v1/applications/distribution', { signal }, scope)
        .then(ensureOk).then(body => distributionResponse.parse(body).data.items),
    ])
    this.activeScope(scope)
    const byId = new Map(releases.map(release => [release.application_id, release]))
    return catalog.map(app => ({
      id: app.id, name: app.name, description: app.description, kind: app.kind,
      isOwner: app.is_owner, ownerName: app.owner.name, state: launchState(app, byId.get(app.id)),
    }))
  }

  async start(accountScope: unknown, applicationId: unknown): Promise<string> {
    const scope = this.activeScope(accountScope)
    const id = z.uuid().parse(applicationId)
    const body = await ensureOk(await this.auth.authorizedRequest(
      `/api/v1/applications/${id}/conversations`, {
        method: 'POST',
        signal: AbortSignal.timeout(30_000),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ channel: 'direct' }),
      }, scope,
    ))
    this.activeScope(scope)
    return startResponse.parse(body).data.conversation_id
  }
}
