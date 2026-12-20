import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { attributionHeaders, isContextWindowExceededError, LlmAdapter, LlmError } from '@deepseek-ai/dsh-llm'
import z from '@deepseek-ai/schemastery'
import { Accounts, tokenNeedsRefresh } from './accounts.js'
import { CatalogStore } from './catalog-store.js'
import { isCatalogUnauthorized, issuer, jsonRequest, SiwcError } from './http.js'
import { LocalSettings } from './local-settings.js'
import { ModelCatalog, unresolvedModel } from './models.js'
import { registerRequestOrigin, unauthorizedSource } from './origin.js'
import { assertInferencePurpose, lastResponseModes, providerId } from './request.js'
import { streamResponse } from './responses.js'
import { registerSettingsApi, registerUnavailableSettings } from './settings-api.js'
import { createTransport } from './transport.js'

export const name = 'dsh-gpt-kit'
export const inject = ['llm', 'credentials', 'connection', 'sessions']
export const Config = z.object({ personalProfile: z.boolean().default(true) })

const retryableHttpStatuses = [500, 502, 503, 504]
const retryableCodes = Object.freeze([
  ...retryableHttpStatuses.map(status => `HTTP_${status}`),
  'server_error', 'STREAM_IDLE_TIMEOUT', 'STREAM_INTERRUPTED', 'CHATGPT_REQUEST_FAILED',
])
const retryPolicy = Object.freeze({
  mode: 'normal', maxRetries: 2, initialDelayMs: 1000, maxDelayMs: 8000, jitterRatio: 0.1, retryableCodes,
})

async function checkIdentity(fetcher, signal) {
  const metadata = await jsonRequest(fetcher, `${issuer}/.well-known/openid-configuration`, { signal })
  if (metadata?.issuer !== issuer) throw new SiwcError('INVALID_OIDC_METADATA', 'Unexpected OpenAI identity issuer.')
}

function deferredCatalogRefresh() {
  return new SiwcError('CATALOG_REFRESH_DEFERRED', 'ChatGPT authorization could not be refreshed in the background.')
}

export class ChatGptPlanAdapter extends LlmAdapter {
  constructor({ accounts, local, fetcher, attachments, sessionFor, assertSource, canPrepare, announceModels, reportDiagnostic, catalogStore }) {
    super()
    this.accounts = accounts
    this.local = local
    this.fetcher = fetcher
    this.attachments = attachments
    this.sessionFor = sessionFor
    this.assertSource = assertSource
    this.canPrepare = canPrepare
    this.reportDiagnostic = reportDiagnostic
    this.lastRequest = new WeakMap()
    this.retryCalls = new WeakMap()
    this.catalog = new ModelCatalog(fetcher, () => typeof this.attachments()?.readImageRequest === 'function', catalogStore)
    this.announceModels = announceModels
  }

  providerInfo(provider) { return { id: provider, name: 'ChatGPT' } }

  providerRetryPolicy() { return retryPolicy }

  async readCatalog(account, signal, refresh) {
    const live = await this.accounts.requestSignal(account)
    const combined = signal ? AbortSignal.any([signal, live]) : live
    try {
      return await this.catalog.read(account, combined, refresh)
    } catch (error) {
      if (!isCatalogUnauthorized(error)) throw error
      return this.catalog.read(await this.accounts.access(account, combined, account.tokens.access), combined, true)
    }
  }

  async catalogAccount({ registrationId, connectionId }) {
    const account = await this.accounts.catalogAccount()
    if (!account || account.registrationId !== registrationId || account.connectionId !== connectionId) {
      throw new SiwcError('ACCOUNT_CHANGED', 'The ChatGPT connection changed.')
    }
    return account
  }

  async discoverCatalog(target, signal) {
    let account = await this.catalogAccount(target)
    const refreshAccount = async rejectedAccess => {
      try {
        return await this.accounts.access(account, signal, rejectedAccess)
      } catch (error) {
        if (['ACCOUNT_CHANGED', 'SIGN_IN_REQUIRED', 'REAUTH_REQUIRED'].includes(error?.code)) throw error
        // Explicit throttling and unavailability can be retried. A transport or
        // storage failure can leave the rotation outcome unknown.
        if (error instanceof SiwcError && [429, 500, 502, 503, 504].includes(error.status)) throw error
        throw deferredCatalogRefresh()
      }
    }
    if (tokenNeedsRefresh(account)) account = await refreshAccount(undefined)
    try {
      await this.catalog.read(account, signal, true)
    } catch (error) {
      if (!isCatalogUnauthorized(error)) throw error
      const refreshed = await refreshAccount(account.tokens.access)
      try {
        await this.catalog.read(refreshed, signal, true)
      } catch (retryError) {
        if (isCatalogUnauthorized(retryError)) throw deferredCatalogRefresh()
        throw retryError
      }
    }
    await this.catalogAccount(target)
    this.accounts.ensureRevision(account.revision)
  }

  async hydrateCatalog(account) {
    if (!account) return false
    return await this.catalog.hydrate(account)
  }

  async listModels() {
    try {
      const account = await this.accounts.catalogAccount()
      if (account) {
        await this.hydrateCatalog(account)
        this.accounts.ensureRevision(account.revision)
      }
      const models = this.discover(account)
      if (!models) return []
      const settings = await this.local.read()
      this.accounts.ensureRevision(account.revision)
      const hidden = this.local.hiddenModels(settings, account.registrationId)
      return [...models.values()].filter(model => !hidden.has(model.id))
    } catch (error) {
      if (error?.code === 'ACCOUNT_CHANGED') return []
      throw error
    }
  }

  discover(account) {
    const target = account && { registrationId: account.registrationId, connectionId: account.connectionId }
    return this.catalog.discover(target, (target, signal) => this.discoverCatalog(target, signal), this.announceModels)
  }

  async prepareCall(_provider, id, signal, resolvingModel = false) {
    try {
      if (!this.canPrepare(signal, resolvingModel)) {
        // AgentLoop prepares before the stream hook. Stay offline from here so
        // an unadmitted turn can report a source error without loading models.
        const model = await this.cachedModel(id) ?? unresolvedModel(id)
        return { model, stream: options => this.run(options) }
      }
      const retry = this.retryCalls.get(signal)
      if (retry) this.accounts.ensureRevision(retry.connection.revision)
      const account = await this.accounts.access(retry?.connection, signal)
      const cached = this.catalog.cached(account.connectionId)?.models.get(id)
      const model = retry?.model.id === id ? retry.model : cached ?? (await this.readCatalog(account, signal)).get(id)
      if (!model) throw new SiwcError('MODEL_NOT_AVAILABLE', 'This model is not in the connected ChatGPT account catalog.')
      return { model, stream: options => this.run(options, account, model) }
    } catch (error) {
      signal?.throwIfAborted()
      throw LlmError.fromFailure(requestFailure(error))
    }
  }

  async cachedModel(id) {
    const account = await this.accounts.catalogAccount()
    if (account && !this.catalog.cached(account.connectionId)) await this.hydrateCatalog(account)
    return account && this.catalog.cached(account.connectionId)?.models.get(id)
  }

  async warmup() {
    try {
      if (this.catalog.closed) return
      const account = await this.accounts.catalogAccount()
      if (!account || this.catalog.closed) return
      const hydrated = await this.hydrateCatalog(account)
      const current = await this.accounts.catalogAccount()
      if (this.catalog.closed || !current || current.registrationId !== account.registrationId ||
          current.connectionId !== account.connectionId || current.revision !== account.revision) return
      if (hydrated) this.announceModels()
      if (!this.catalog.closed) this.discover(current)
    } catch {
      // Best-effort startup warmup must not affect plugin activation.
    }
  }

  async resolveModel(provider, id, signal) {
    signal?.throwIfAborted()
    const model = await this.cachedModel(id)
    signal?.throwIfAborted()
    if (model) return model
    // An owner prompt may parse image capabilities before the catalog has loaded.
    if (this.canPrepare(signal, true)) return (await this.prepareCall(provider, id, signal, true)).model
    throw new LlmError('This model is not in the connected ChatGPT account catalog.', 'MODEL_NOT_AVAILABLE')
  }

  async* stream(options) {
    try {
      this.assertSource(options, false)
      assertInferencePurpose(options, (await this.local.read()).settings)
      const prepared = await this.prepareCall(options.provider, options.model, options.signal)
      yield* prepared.stream(options)
    } catch (error) {
      yield terminalError(error, options.signal)
    }
  }

  async* run(options, expected, model) {
    let signal = options.signal
    const attemptSignal = options.purpose === undefined ? signal : undefined
    let account
    let availability
    let usage
    const isCurrentRegistration = () => this.accounts.isCurrentRegistration(account.registrationId, account.connectionId)
    try {
      options = this.assertSource(options)
      if (attemptSignal) this.retryCalls.delete(attemptSignal)
      const { settings } = await this.local.read()
      assertInferencePurpose(options, settings)
      account = await this.accounts.access(expected, signal)
      const live = await this.accounts.requestSignal(account)
      signal = signal ? AbortSignal.any([signal, live]) : live
      availability = await this.local.assertAvailable(account.registrationId)
      model ??= this.catalog.cached(account.connectionId)?.models.get(options.model) ?? (await this.readCatalog(account, signal)).get(options.model)
      if (!model) throw new SiwcError('MODEL_NOT_AVAILABLE', 'This model is not in the connected ChatGPT account catalog.')
      // Refresh stale model metadata outside the authorized response's critical path.
      this.discover(account)
      const session = options.sessionId === undefined ? undefined : this.sessionFor(options.sessionId)
      const previous = session && this.lastRequest.get(session)
      const latestModes = options.purpose === 'compaction' && session
        ? previous?.connectionId === account.connectionId && previous.model === options.model ? previous.modes
          : lastResponseModes(session.deriveMessages(), options, account.connectionId)
        : undefined
      const features = { model, settings, attachments: this.attachments(), latestModes }
      // The earlier request may have overflowed before it could log an assistant reply.
      const onRequest = session && options.purpose === undefined ? modes => {
        this.lastRequest.set(session, { connectionId: account.connectionId, model: options.model, modes })
      } : undefined
      for await (const chunk of streamResponse({ accounts: this.accounts, account, options: { ...options, signal },
        fetcher: this.fetcher, features, onRequest, classifyContext: isContextWindowExceededError })) {
        if (chunk.type === 'usage') usage = chunk.usage
        if (chunk.type === 'finish') await this.local.record(account.registrationId, usage, isCurrentRegistration).catch(() => undefined)
        signal.throwIfAborted()
        yield chunk
      }
    } catch (error) {
      if (error instanceof SiwcError && error.diagnostic) this.reportDiagnostic(error.diagnostic)
      if (error?.code === 'RESPONSE_INCOMPLETE' && usage && account && !signal?.aborted) {
        await this.local.record(account.registrationId, usage, isCurrentRegistration).catch(() => undefined)
      }
      if (account && availability && !signal?.aborted && !error?.localPause && error?.code === 'subscription_sharing_usage_limit_exceeded') {
        await this.local.limit(account.registrationId, isCurrentRegistration, availability).catch(() => undefined)
      }
      const terminal = terminalError(error, signal)
      if (attemptSignal && account && model && terminal.reason.kind === 'error' && retryableCodes.includes(terminal.reason.failure.code)) {
        // rc.5 prepares a fresh call with the same turn signal on retry. Keep
        // the original route and model defaults even if discovery finishes meanwhile.
        const { registrationId, connectionId, clientId, subject, revision } = account
        this.retryCalls.set(attemptSignal, { model, connection: { registrationId, connectionId, clientId, subject, revision } })
      }
      yield terminal
    }
  }
}

function requestFailure(error) {
  if (error instanceof LlmError) return error.failure
  return error instanceof SiwcError ? {
    // Host recovery matches the code alone. A transient-looking error body
    // cannot turn an HTTP client error into a retry.
    code: error.status >= 400 && !retryableHttpStatuses.includes(error.status) && retryableCodes.includes(error.code)
      ? `HTTP_${error.status}` : error.code,
    message: error.message,
    ...(error.status === undefined ? {} : { status: error.status }),
    ...(error.requestId === undefined ? {} : { requestId: error.requestId }),
    ...(error.offloadImages === undefined ? {} : { offloadImages: error.offloadImages }),
  } : { code: 'CHATGPT_INTERNAL_ERROR', message: 'Could not complete the ChatGPT plan request.' }
}

function terminalError(error, signal) {
  if (signal?.aborted && signal.reason instanceof SiwcError && signal.reason.code === 'REAUTH_REQUIRED') error = signal.reason
  else if (signal?.aborted) return { type: 'finish', reason: { kind: 'aborted', failure: { code: 'ABORTED', message: 'ChatGPT request cancelled.' } } }
  return { type: 'finish', reason: { kind: 'error', failure: requestFailure(error) } }
}

export function apply(ctx, config = {}) {
  const unavailable = process.platform !== 'win32' ? 'UNSUPPORTED_PLATFORM'
    : config.personalProfile === false ? 'PROFILE_DISABLED' : undefined
  if (unavailable) {
    ctx.inject(['connection'], host => registerUnavailableSettings(host, unavailable))
    return
  }
  const key = credentialKey(name, providerId)
  const catalogStore = new CatalogStore(ctx.credentials, credentialKey(name, 'catalog'),
    (registrationId, connectionId) => accounts.isCurrentActiveConnection(registrationId, connectionId))
  const local = new LocalSettings(ctx.credentials, credentialKey(name, 'settings'))
  const transport = createTransport(local, attributionHeaders)
  const announce = () => ctx.emit('llm/adapters-updated')
  const { assertSource, canPrepare } = registerRequestOrigin(ctx, signal => terminalError(unauthorizedSource(), signal))
  const clearCatalog = async id => {
    adapter.catalog.clearRegistration(id)
    await catalogStore.remove(id).catch(() => undefined)
  }
  const accounts = new Accounts({ credentials: ctx.credentials, key, installationKey: credentialKey(name, 'installation'), fetcher: transport.request,
    onDisconnect: clearCatalog,
    announce() {
      void reconcileDiscovery()
      announce()
    },
  })
  const adapter = new ChatGptPlanAdapter({ accounts, local, fetcher: transport.request,
    attachments: () => ctx.get('attachments'), sessionFor: id => ctx.sessions.get(id), assertSource, canPrepare,
    announceModels: () => ctx.emit('llm/models-updated', providerId),
    reportDiagnostic: value => ctx.logger.warn('ChatGPT Responses: %s', value), catalogStore })
  const reconcileDiscovery = () => adapter.catalog.reconcileDiscovery(() => accounts.catalogAccount()).catch(() => undefined)
  ctx.effect(() => ctx.llm.registerAdapter([providerId], adapter))
  void adapter.warmup()
  ctx.inject(['connection'], host => registerSettingsApi(host, {
    accounts, local,
    readCatalog: (account, signal, refresh) => adapter.readCatalog(account, signal, refresh),
    clearRegistration: clearCatalog,
    announceModelsChanged: announce,
    checkNetwork: signal => checkIdentity(transport.request, signal),
  }))
  ctx.on('credentials/record-updated', async changed => {
    if (changed !== key) return
    const invalidated = await accounts.credentialsChanged()
    await reconcileDiscovery()
    if (invalidated || (!accounts.changing && !accounts.removing)) announce()
  })
  ctx.on('dispose', () => {
    adapter.catalog.close()
    accounts.stopRequests()
    accounts.decoded.clear()
    return transport.close()
  })
}
