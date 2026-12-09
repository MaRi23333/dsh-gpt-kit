import { jsonRequest, resource, SiwcError } from './http.js'
import { providerId } from './request.js'

const catalogLifetimeMs = 5 * 60_000
const catalogRetryMs = 15_000
const stopRetrying = ['ACCOUNT_CHANGED', 'SIGN_IN_REQUIRED', 'REAUTH_REQUIRED']
const effortNames = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' }
const fullEfforts = ['low', 'medium', 'high', 'xhigh', 'max']
// Public Responses model pages document these capabilities. The account or
// workspace can still restrict them. Context is taken only from the account.
const documentedModels = new Map([
  ['gpt-6.2-sol', fullEfforts],
  ['gpt-6.2-astra', fullEfforts],
  ['gpt-6.1-sol', fullEfforts],
  ['gpt-5.6', ['none', ...fullEfforts]],
  ['gpt-5.6-sol', ['none', ...fullEfforts]],
])

function effortId(value) {
  const id = typeof value === 'string' ? value : value?.effort
  return typeof id === 'string' && Object.hasOwn(effortNames, id) ? id : undefined
}

// Host preparation validates selected effort before stream admission. This
// placeholder only carries the call to that admission check without I/O.
export function unresolvedModel(id) {
  return { provider: providerId, id, name: id,
    reasoning: { efforts: Object.entries(effortNames).map(([id, name]) => ({ id, name })) } }
}

function visibleModels(payload, canReadImages) {
  if (!Array.isArray(payload?.models)) throw new SiwcError('INVALID_MODEL_CATALOG', 'OpenAI did not return the ChatGPT plan model catalog.')
  const models = new Map()
  for (const item of payload.models) {
    if (item?.visibility !== 'list' || typeof item.slug !== 'string' || !item.slug || models.has(item.slug)) continue
    const contextWindow = item.context_window
    const documented = documentedModels.get(item.slug)
    const modalities = Array.isArray(item.input_modalities) && item.input_modalities.every(value => typeof value === 'string')
      ? item.input_modalities : documented && ['text', 'image']
    const inputModalities = modalities && ['text', ...(canReadImages ? ['image'] : [])].filter(value => modalities.includes(value))
    const levels = [item.supported_reasoning_levels, item.reasoning_efforts].find(Array.isArray)
    const efforts = levels ? [...new Set(levels.map(effortId).filter(Boolean))] : documented
    const defaultEffort = effortId(item.default_reasoning_level)
    const reasoningSummary = [item.supports_reasoning_summary_parameter, item.supports_reasoning_summaries, documented && true]
      .find(value => typeof value === 'boolean')
    models.set(item.slug, {
      provider: providerId,
      id: item.slug,
      name: typeof item.display_name === 'string' && item.display_name ? item.display_name : item.slug,
      ...(inputModalities === undefined ? {} : { inputModalities }),
      ...(reasoningSummary === undefined ? {} : { reasoningSummary }),
      ...(efforts?.length ? { reasoning: { efforts: efforts.map(id => ({ id, name: effortNames[id] })) } } : {}),
      // The picker displays the upstream default while unset requests inherit it upstream.
      ...(defaultEffort && (!efforts || efforts.includes(defaultEffort)) ? { reasoningDefaultEffort: defaultEffort } : {}),
      badge: { text: { en: 'ChatGPT subscription', zh: 'ChatGPT 订阅' }, tone: 'info' },
      ...(Number.isSafeInteger(contextWindow) && contextWindow > 0 ? { context: { contextWindow } } : {}),
    })
  }
  return models
}

export class ModelCatalog {
  constructor(fetcher, canReadImages = () => false) {
    this.fetcher = fetcher
    this.canReadImages = canReadImages
    this.sequence = 0
  }

  cached(connectionId, canReadImages = this.canReadImages()) {
    const saved = this.saved
    if (saved && saved.connectionId === connectionId && saved.canReadImages === canReadImages) return saved
  }

  stopDiscovery() {
    if (!this.discovery) return
    const job = this.discovery
    this.discovery = undefined
    clearTimeout(job.timer)
    job.controller.abort()
  }

  async reconcileDiscovery(readConnection) {
    const job = this.discovery
    if (!job) return
    const connection = await readConnection()
    if (this.discovery === job && job.connectionId !== connection?.connectionId) this.stopDiscovery()
  }

  close() {
    this.closed = true
    this.stopDiscovery()
    this.saved = undefined
  }

  // rc.5 publishes a single directory for all providers, so discovery can only
  // return local metadata here. The account-bound load publishes its own update.
  discover(connection, load, announce) {
    if (this.closed) return
    if (this.discovery && this.discovery.connectionId !== connection?.connectionId) this.stopDiscovery()
    if (!connection) return
    const saved = this.cached(connection.connectionId)
    if (saved && saved.expiresAt > Date.now()) {
      if (this.discovery?.timer || this.discovery?.deferred) this.stopDiscovery()
      return saved.models
    }
    if (!this.discovery) {
      const job = { connectionId: connection.connectionId, controller: new AbortController() }
      this.discovery = job
      const refresh = async () => {
        job.timer = undefined
        try {
          await load(connection, job.controller.signal)
        } catch (error) {
          if (this.discovery !== job) return
          if (error?.code === 'CATALOG_REFRESH_DEFERRED') {
            // Keep this connection parked so repeated picker reads cannot
            // restart a refresh whose rotation may already have happened.
            job.deferred = true
            return
          }
          if (stopRetrying.includes(error?.code)) {
            this.discovery = undefined
            return
          }
          job.timer = setTimeout(refresh, catalogRetryMs)
          job.timer.unref()
          return
        }
        if (this.discovery !== job) return
        this.discovery = undefined
        announce()
      }
      void refresh()
    }
    return saved?.models
  }

  async read(account, signal, refresh = false) {
    const canReadImages = this.canReadImages()
    signal?.throwIfAborted()
    const saved = this.cached(account.connectionId, canReadImages)
    if (!refresh && saved && Date.now() < saved.expiresAt) return saved.models
    const sequence = ++this.sequence
    const payload = await jsonRequest(this.fetcher, `${resource}/models`, {
      headers: { authorization: `Bearer ${account.tokens.access}`, accept: 'application/json' }, signal,
    })
    signal?.throwIfAborted()
    const models = visibleModels(payload, canReadImages)
    if (!this.closed && (!this.saved || sequence > this.saved.sequence)) {
      this.saved = { connectionId: account.connectionId, canReadImages, expiresAt: Date.now() + catalogLifetimeMs, models, sequence }
    }
    return models
  }
}
