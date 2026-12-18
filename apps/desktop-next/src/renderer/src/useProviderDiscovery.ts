import { useLayoutEffect, useState } from 'react'
import type { ModelProviderModel } from '../../shared/model-providers'
import { cleanSettingsUrl, credentialRequired, discoveryFailure, endpointFor, type ProviderDraft } from './providerForm'

const empty: ModelProviderModel[] = []
type Catalog = {
  models: ModelProviderModel[]
  pending: boolean
  failure?: ReturnType<typeof discoveryFailure>
}

// Editing names, selections and capability fields must not cause another provider request.
export function useProviderDiscovery(draft: ProviderDraft | null, confirmed: boolean) {
  const endpoint = draft && confirmed && !credentialRequired(draft) ? endpointFor(draft) : null
  const baseUrl = endpoint && cleanSettingsUrl(endpoint.baseUrl, 'provider')
  const providerId = endpoint?.providerId
  const apiKey = endpoint?.apiKey
  const source = endpoint?.source
  const protocol = endpoint?.protocol
  const anthropicAuth = endpoint?.anthropicAuth
  const [catalog, setCatalog] = useState<Catalog>({ models: empty, pending: false })
  const [revision, setRevision] = useState(0)

  useLayoutEffect(() => {
    if (!baseUrl) {
      setCatalog({ models: empty, pending: false })
      return
    }
    let active = true
    setCatalog({ models: empty, pending: true })
    // Coalesce typing/paste events. The endpoint only lists models, never probes a turn.
    const timer = window.setTimeout(async () => {
      try {
        const models = await window.linksense.discoverModels({ baseUrl, providerId, apiKey, source, protocol, anthropicAuth })
        if (active) setCatalog({ models, pending: false })
      } catch (error) {
        if (active) setCatalog({ models: empty, pending: false, failure: discoveryFailure(error) })
      }
    }, source === 'magpie' ? 0 : 550)
    return () => {
      active = false
      window.clearTimeout(timer)
    }
  }, [baseUrl, providerId, apiKey, source, protocol, anthropicAuth, revision])

  return { ...catalog, refresh: () => setRevision(value => value + 1) }
}
