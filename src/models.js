import { jsonRequest, resource, SiwcError } from './http.js'
import { providerId } from './request.js'

const catalogLifetimeMs = 5 * 60_000
const catalogRetryMs = 15_000
const catalogMaxRetryMs = 5 * 60_000
const catalogDeferredRetryMs = 60_000
const catalogMaxDeferredRetryMs = 5 * 60_000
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

export function sanitizeCatalogEntries(entries) {
  if (!Array.isArray(entries)) return []
  const clean = []
  const seen = new Set()
  for (const entry of entries) {
    if (typeof entry?.id !== 'string' || !entry.id || seen.has(entry.id) ||
        typeof entry.name !== 'string' || !entry.name) continue
    seen.add(entry.id)
    const sanitized = { id: entry.id, name: entry.name }
    if (Array.isArray(entry.inputModalities)) {
      const modalities = entry.inputModalities.filter(value => value === 'text' || value === 'image')
      sanitized.inputModalities = ['text', 'image'].filter(value => modalities.includes(value))
    }
    if (typeof entry.reasoningSummary === 'boolean') sanitized.reasoningSummary = entry.reasoningSummary
    if (Array.isArray(entry.efforts)) {
      const efforts = [...new Set(entry.efforts.filter(value => typeof value === 'string' && Object.hasOwn(effortNames, value)))]
      if (efforts.length) sanitized.efforts = efforts
    }
    if (typeof entry.defaultEffort === 'string' && Object.hasOwn(effortNames, entry.defaultEffort) &&
        (!sanitized.efforts || sanitized.efforts.includes(entry.defaultEffort))) {
      sanitized.defaultEffort = entry.defaultEffort
    }
    if (Number.isSafeInteger(entry.contextWindow) && entry.contextWindow > 0) sanitized.contextWindow = entry.contextWindow
    clean.push(sanitized)
  }
  return clean
}

export function normalizeCatalogEntries(payload) {
  if (!Array.isArray(payload?.models)) throw new SiwcError('INVALID_MODEL_CATALOG', 'OpenAI did not return the ChatGPT plan model catalog.')
  const entries = []
  const seen = new Set()
  for (const item of payload.models) {
    if (item?.visibility !== 'list' || typeof item.slug !== 'string' || !item.slug || seen.has(item.slug)) continue
    seen.add(item.slug)
    const contextWindow = item.context_window
    const documented = documentedModels.get(item.slug)
    const modalities = Array.isArray(item.input_modalities) && item.input_modalities.every(value => typeof value === 'string')
      ? item.input_modalities : documented && ['text', 'image']
    const levels = [item.supported_reasoning_levels, item.reasoning_efforts].find(Array.isArray)
    const efforts = levels ? [...new Set(levels.map(effortId).filter(Boolean))] : documented
    const defaultEffort = effortId(item.default_reasoning_level)
    const reasoningSummary = [item.supports_reasoning_summary_parameter, item.supports_reasoning_summaries, documented && true]
      .find(value => typeof value === 'boolean')
    entries.push({
      id: item.slug,
      name: typeof item.display_name === 'string' && item.display_name ? item.display_name : item.slug,
      ...(modalities === undefined ? {} : { inputModalities: ['text', 'image'].filter(value => modalities.includes(value)) }),
      ...(reasoningSummary === undefined ? {} : { reasoningSummary }),
      ...(efforts?.length ? { efforts } : {}),
      // The picker displays the upstream default while unset requests inherit it upstream.
      ...(defaultEffort && (!efforts || efforts.includes(defaultEffort)) ? { defaultEffort } : {}),
      ...(Number.isSafeInteger(contextWindow) && contextWindow > 0 ? { contextWindow } : {}),
    })
  }
  return entries
}

export function projectModels(entries, canReadImages) {
  const models = new Map()
  for (const entry of entries) {
    const inputModalities = entry.inputModalities === undefined ? undefined
      : ['text', ...(canReadImages ? ['image'] : [])].filter(value => entry.inputModalities.includes(value))
    models.set(entry.id, {
      provider: providerId,
      id: entry.id,
      name: entry.name,
      ...(inputModalities === undefined ? {} : { inputModalities }),
      ...(entry.reasoningSummary === undefined ? {} : { reasoningSummary: entry.reasoningSummary }),
      ...(entry.efforts?.length ? { reasoning: { efforts: entry.efforts.map(id => ({ id, name: effortNames[id] })) } } : {}),
      ...(entry.defaultEffort ? { reasoningDefaultEffort: entry.defaultEffort } : {}),
      badge: { text: { en: 'ChatGPT subscription', zh: 'ChatGPT 订阅' }, tone: 'info' },
      ...(entry.contextWindow ? { context: { contextWindow: entry.contextWindow } } : {}),
    })
  }
  return models
}

function catalogSnapshot({ registrationId, connectionId, expiresAt, entries, sequence, hydrated = false }, canReadImages) {
  let projectedModalities
  let projected
  const snapshot = { registrationId, connectionId, expiresAt, entries, sequence, hydrated }
  Object.defineProperty(snapshot, 'models', {
    enumerable: true,
    get() {
      const enabled = Boolean(canReadImages())
      if (projected === undefined || projectedModalities !== enabled) {
        projected = projectModels(entries, enabled)
        projectedModalities = enabled
      }
      return projected
    },
  })
  return snapshot
}

export class ModelCatalog {
  constructor(fetcher, canReadImages = () => false, store) {
    this.fetcher = fetcher
    this.canReadImages = canReadImages
    this.store = store
    this.sequence = 0
    this.hydrating = new Map()
  }

  cached(connectionId) {
    const saved = this.saved
    if (saved && saved.connectionId === connectionId) return saved
  }

  stopDiscovery() {
    if (!this.discovery) return
    const job = this.discovery
    this.discovery = undefined
    clearTimeout(job.timer)
    job.controller.abort()
  }

  async reconcileDiscovery(readConnection) {
    const hydratingKeys = [...this.hydrating.keys()]
    if (!this.discovery && !this.saved && hydratingKeys.length === 0) return
    const connection = await readConnection()
    const connectionId = connection?.connectionId
    if (this.discovery && this.discovery.connectionId !== connectionId) this.stopDiscovery()
    if (this.saved && this.saved.connectionId !== connectionId) this.saved = undefined
    if ((hydratingKeys.length > 0 || this.hydrating.size > 0) &&
        [...hydratingKeys, ...this.hydrating.keys()].some(id => id !== connectionId)) {
      this.sequence++
    }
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
      const job = {
        registrationId: connection.registrationId,
        connectionId: connection.connectionId,
        controller: new AbortController(),
        attempts: 0,
        deferredAttempts: 0,
      }
      this.discovery = job
      const refresh = async () => {
        job.timer = undefined
        job.deferred = false
        try {
          await load(connection, job.controller.signal)
        } catch (error) {
          if (this.discovery !== job) return
          if (error?.code === 'CATALOG_REFRESH_DEFERRED') {
            job.deferred = true
            const delay = Math.min(catalogDeferredRetryMs * 2 ** job.deferredAttempts, catalogMaxDeferredRetryMs)
            job.deferredAttempts++
            job.timer = setTimeout(refresh, delay)
            job.timer.unref()
            return
          }
          if (stopRetrying.includes(error?.code)) {
            this.discovery = undefined
            return
          }
          job.deferred = false
          const delay = Math.min(catalogRetryMs * 2 ** job.attempts, catalogMaxRetryMs)
          job.attempts++
          job.timer = setTimeout(refresh, delay)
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
    signal?.throwIfAborted()
    const saved = this.cached(account.connectionId)
    if (!refresh && saved && Date.now() < saved.expiresAt) return saved.models
    const sequence = ++this.sequence
    const payload = await jsonRequest(this.fetcher, `${resource}/models`, {
      headers: { authorization: `Bearer ${account.tokens.access}`, accept: 'application/json' }, signal,
    })
    signal?.throwIfAborted()
    const entries = normalizeCatalogEntries(payload)
    // Only a structurally valid catalog can authoritatively remove all models.
    const authoritativeEmpty = entries.length === 0 && payload.models.every(item =>
      typeof item?.slug === 'string' && Boolean(item.slug.trim()) &&
      typeof item.visibility === 'string' && Boolean(item.visibility.trim()) &&
      item.visibility === item.visibility.trim() && item.visibility !== 'list')
    if (!this.closed && (!this.saved || sequence > this.saved.sequence ||
        (this.saved.hydrated && sequence === this.saved.sequence && this.saved.connectionId === account.connectionId))) {
      this.saved = catalogSnapshot({
        registrationId: account.registrationId,
        connectionId: account.connectionId,
        expiresAt: Date.now() + catalogLifetimeMs,
        entries,
        sequence,
        hydrated: false,
      }, this.canReadImages)
      if (this.discovery && this.discovery.connectionId === account.connectionId &&
          (this.discovery.timer || this.discovery.deferred)) this.stopDiscovery()
      if (this.store && account.registrationId && !this.closed && (entries.length > 0 || authoritativeEmpty) &&
          this.saved?.connectionId === account.connectionId && this.saved?.sequence === sequence) {
        try {
          await this.store.save(account.registrationId, account.connectionId, entries)
        } catch {
          // Catalog persistence is best-effort and must not break live reads.
        }
      }
      return this.saved?.models ?? projectModels(entries, Boolean(this.canReadImages()))
    }
    return projectModels(entries, Boolean(this.canReadImages()))
  }

  async hydrate(account) {
    if (this.closed || !this.store || !account?.registrationId || !account?.connectionId) return false
    if (this.cached(account.connectionId)) return false
    const { connectionId } = account
    const pending = this.hydrating.get(connectionId)
    if (pending) return pending
    let operation
    operation = this.hydrateOnce(account).finally(() => {
      if (this.hydrating.get(connectionId) === operation) this.hydrating.delete(connectionId)
    })
    this.hydrating.set(connectionId, operation)
    return operation
  }

  async hydrateOnce(account) {
    const startSequence = this.sequence
    let snapshot
    try {
      snapshot = await this.store.read(account.registrationId, account.connectionId)
    } catch {
      return false
    }
    if (!snapshot || this.closed || this.sequence !== startSequence || this.cached(account.connectionId)) return false
    this.saved = catalogSnapshot({
      registrationId: account.registrationId,
      connectionId: account.connectionId,
      expiresAt: 0,
      entries: snapshot.entries,
      sequence: startSequence,
      hydrated: true,
    }, this.canReadImages)
    return true
  }

  clearRegistration(registrationId) {
    this.sequence++
    if (registrationId && this.saved?.registrationId === registrationId) this.saved = undefined
    if (registrationId && this.discovery?.registrationId === registrationId) this.stopDiscovery()
  }
}
