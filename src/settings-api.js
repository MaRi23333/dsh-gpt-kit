import { SiwcError } from './http.js'
import { authorizationStartPath } from './oauth.js'

const root = '/api/dsh-gpt-kit'
const oauthActions = new Set(['signin', 'new-account', 'enable-plan'])
const connectionConflicts = ['AUTHORIZATION_BUSY', 'ACCOUNT_CHANGED', 'REVOCATION_BUSY']
const registrationIdPattern = /^[a-f0-9-]{36}$/i
const json = (payload, status = 200) => Response.json(payload, { status, headers: { 'cache-control': 'no-store' } })
const changed = () => new SiwcError('ACCOUNT_CHANGED', 'The ChatGPT connection changed. Select the intended account and try again.')
const isRegistrationId = value => typeof value === 'string' && registrationIdPattern.test(value)
const isNonOwnerPeer = peer => peer !== undefined && peer?.principal?.kind !== 'owner'

function errorResponse(error) {
  const code = error instanceof SiwcError ? error.code : 'SETTINGS_UNAVAILABLE'
  const status = connectionConflicts.includes(code) ? 409
    : code === 'REAUTH_REQUIRED' ? 401
    : ['INVALID_ACTION', 'INVALID_SETTINGS', 'INVALID_PROXY', 'INVALID_NICKNAME', 'ACCOUNT_NOT_FOUND', 'SIGN_IN_REQUIRED', 'MODEL_NOT_AVAILABLE'].includes(code) ? 400 : 503
  return json({ error: code }, status)
}

function authorizeUrl(value) {
  const url = typeof value === 'string' ? URL.parse(value) : null
  const direct = url?.origin === 'https://auth.openai.com' && url.pathname === '/api/accounts/authorize' && !url.searchParams.has('id_token_hint')
  const local = url?.protocol === 'http:' && url.hostname === '127.0.0.1' && url.port && url.pathname === authorizationStartPath &&
    url.searchParams.size === 1 && /^[a-z0-9_-]{43}$/i.test(url.searchParams.get('state') ?? '')
  if ((!direct && !local) || url.username || url.password || url.hash) {
    throw new SiwcError('INVALID_AUTHORIZATION_URL', 'Could not prepare a safe ChatGPT authorization URL.')
  }
  return url.href
}

export function registerUnavailableSettings(ctx, error) {
  return ctx.connection.fetch.register({
    path: root + '/status', methods: ['GET'], requestBody: 'buffered',
    fetch: (_request, peer) => isNonOwnerPeer(peer) ? json({ error: 'FORBIDDEN' }, 403) : json({ error }, 503),
  })
}

export function registerSettingsApi(ctx, { accounts, local, readCatalog, announceModelsChanged, checkNetwork, clearRegistration }) {
  let pending
  let outcome

  async function status() {
    const [view, stored] = await Promise.all([accounts.view(), local.read()])
    return {
      ...view, settings: stored.settings, welcomeSeen: stored.welcomeSeen,
      registrations: view.registrations.map(account => {
        const nickname = stored.nicknames[account.id]
        return typeof nickname === 'string' && nickname ? { ...account, nickname } : account
      }),
      usage: view.active ? local.usageView(stored, view.active) : null,
      pending: pending?.method ?? null, outcome: outcome ?? null,
      ...(pending?.url ? { url: pending.url } : {}),
    }
  }

  function start(method, target) {
    const attempt = { method, abort: new AbortController() }
    const ready = Promise.withResolvers()
    pending = attempt
    outcome = undefined
    void (async () => {
      let code
      const session = {
        signal: attempt.abort.signal,
        notify(notice) {
          if (notice.code === 'DISCONNECTING') ready.resolve()
          else code = notice.code ?? code
          if (notice.url) {
            attempt.url = authorizeUrl(notice.url)
            ready.resolve()
          }
        },
      }
      try {
        if (method === 'signout') await accounts.signOut(session, target)
        else await accounts.signIn(session, { target, requestConsent: method === 'enable-plan', addAccount: method === 'new-account' })
        outcome = code ?? 'CONNECTED'
      } catch (error) {
        outcome = attempt.abort.signal.aborted ? 'CANCELLED' : error instanceof SiwcError ? error.code
          : error?.name === 'TimeoutError' ? 'AUTHORIZATION_TIMEOUT' : 'AUTHORIZATION_FAILED'
        if (connectionConflicts.includes(outcome) && !attempt.url) ready.reject(error)
      } finally {
        pending = undefined
        ready.resolve()
      }
    })()
    return ready.promise
  }

  async function assertSelection(id, connectionId, revision, signal) {
    if (!await accounts.isCurrentRegistration(id, connectionId, true)) throw changed()
    accounts.ensureRevision(revision)
    signal.throwIfAborted()
  }

  async function action(request) {
    const contentType = request.headers.get('content-type')?.split(';')[0].trim()
    if (contentType !== 'application/json' || request.headers.get('x-dsh-gpt-kit') !== 'settings') {
      return json({ error: 'INVALID_ACTION' }, 415)
    }
    const body = await request.text()
    if (body.length > 4_096) return json({ error: 'INVALID_ACTION' }, 413)
    let input
    try { input = JSON.parse(body) } catch { return json({ error: 'INVALID_ACTION' }, 400) }
    const method = input?.action
    if (method === 'cancel') {
      if (oauthActions.has(pending?.method)) pending.abort.abort()
      return json(await status())
    }
    if (pending) throw new SiwcError('AUTHORIZATION_BUSY', 'A ChatGPT authorization is already in progress.')
    if (oauthActions.has(method) || method === 'signout') {
      const { id, connectionId } = input
      const explicit = isRegistrationId(id) && isRegistrationId(connectionId)
      const initial = method === 'signin' && id === null && connectionId === null
      const oauth = oauthActions.has(method)
      const keys = Object.keys(input).length
      if ((oauth && input.privacyAccepted !== true) ||
          (method === 'new-account' ? keys !== 2 : keys !== (oauth ? 4 : 3) || (!explicit && !initial))) {
        return json({ error: 'INVALID_ACTION' }, 400)
      }
      await start(method, explicit ? { id, connectionId } : null)
      return json(await status())
    }
    if (method === 'network-check') {
      try { await checkNetwork(request.signal); outcome = 'NETWORK_OK' }
      catch { outcome = 'NETWORK_FAILED' }
      return json(await status())
    }
    if (method === 'select') {
      if (typeof input.id !== 'string') return json({ error: 'INVALID_ACTION' }, 400)
      pending = { method }
      try { await accounts.select(input.id) }
      finally { pending = undefined }
    } else if (method === 'remove') {
      const { id, connectionId } = input
      if (Object.keys(input).length !== 3 || !isRegistrationId(id) || !isRegistrationId(connectionId)) {
        return json({ error: 'INVALID_ACTION' }, 400)
      }
      const abort = new AbortController()
      pending = { method, abort }
      outcome = undefined
      let result
      try {
        const revoked = await accounts.remove(id, connectionId, async target => {
          await local.removeRegistration(target)
          await clearRegistration?.(target)
        }, abort.signal)
        result = revoked ? 'REMOVED' : 'REMOVAL_REVOCATION_UNCONFIRMED'
        outcome = result
      } catch (error) {
        if (error instanceof SiwcError && (connectionConflicts.includes(error.code) || error.code === 'ACCOUNT_NOT_FOUND')) throw error
        throw new SiwcError('REMOVAL_FAILED', 'Could not finish removing the saved ChatGPT account.')
      } finally {
        pending = undefined
      }
      return json({ ...await status(), outcome: result })
    } else if (method === 'rename') {
      const { id, connectionId, nickname } = input
      if (Object.keys(input).length !== 4 || !Object.hasOwn(input, 'nickname') || !isRegistrationId(id) || !isRegistrationId(connectionId)) {
        return json({ error: 'INVALID_ACTION' }, 400)
      }
      pending = { method }
      try {
        await local.setNickname(id, nickname, async () => {
          if (!await accounts.isCurrentRegistration(id, connectionId)) throw changed()
          request.signal.throwIfAborted()
        })
      } finally {
        pending = undefined
      }
    } else if (method === 'model-visibility') {
      const { registrationId: id, connectionId, modelId, visible } = input
      if (Object.keys(input).length !== 5 || !isRegistrationId(id) || !isRegistrationId(connectionId) ||
          typeof modelId !== 'string' || !modelId || typeof visible !== 'boolean') {
        return json({ error: 'INVALID_ACTION' }, 400)
      }
      const account = await accounts.accessRegistration(id, connectionId, request.signal)
      const models = await readCatalog(account, request.signal)
      if (!models.has(modelId)) return json({ error: 'MODEL_NOT_AVAILABLE' }, 400)
      await local.setModelVisibility(id, modelId, visible, () => assertSelection(id, connectionId, account.revision, request.signal))
      announceModelsChanged()
    } else if (method === 'configure') {
      await local.configure(input.settings)
    } else if (method === 'welcome') {
      if (input.enableAutomaticTitles !== undefined && input.enableAutomaticTitles !== true) {
        return json({ error: 'INVALID_ACTION' }, 400)
      }
      await local.acknowledgeWelcome(input.enableAutomaticTitles)
    } else if (method === 'resume') {
      const { id, connectionId } = input
      if (Object.keys(input).length !== 3 || !isRegistrationId(id) || !isRegistrationId(connectionId)) {
        return json({ error: 'INVALID_ACTION' }, 400)
      }
      const revision = accounts.revision
      await local.resume(id, () => assertSelection(id, connectionId, revision, request.signal))
    } else {
      return json({ error: 'INVALID_ACTION' }, 400)
    }
    outcome = undefined
    return json(await status())
  }

  const route = (path, method, handle) => ctx.connection.fetch.register({
    path: root + path, methods: [method], requestBody: 'buffered',
    fetch: async (request, peer) => {
      if (isNonOwnerPeer(peer)) return json({ error: 'FORBIDDEN' }, 403)
      try { return await handle(request) } catch (error) { return errorResponse(error) }
    },
  })

  route('/status', 'GET', async () => json(await status()))
  route('/usage-limit', 'GET', async () => {
    const [view, stored] = await Promise.all([accounts.view(), local.read()])
    const connected = view.registrations.some(account => account.id === view.active && account.state === 'connected')
    return json({ connected, paused: connected && local.isPaused(view.active, stored.usage[view.active]) })
  })
  route('/models', 'GET', async request => {
    const params = new URL(request.url).searchParams
    const refresh = params.get('refresh') === '1'
    const id = params.get('registrationId')
    const connectionId = params.get('connectionId')
    const explicit = id !== null || connectionId !== null
    if ((refresh || explicit) && (!isRegistrationId(id) || !isRegistrationId(connectionId))) {
      return json({ error: 'INVALID_ACTION' }, 400)
    }
    const account = explicit ? await accounts.accessRegistration(id, connectionId, request.signal)
      : await accounts.access(undefined, request.signal)
    const [models, settings] = await Promise.all([readCatalog(account, request.signal, refresh), local.read()])
    accounts.ensureRevision(account.revision)
    const hidden = local.hiddenModels(settings, account.registrationId)
    if (refresh) announceModelsChanged()
    return json({
      registrationId: account.registrationId, connectionId: account.connectionId,
      models: [...models.values()].map(model => ({
        id: model.id, name: model.name, visible: !hidden.has(model.id),
        textInput: model.inputModalities?.includes('text'), imageInput: model.inputModalities?.includes('image'),
        contextWindow: model.context?.contextWindow, reasoning: model.reasoning?.efforts,
        reasoningDefaultEffort: model.reasoningDefaultEffort,
      })),
    })
  })
  route('/action', 'POST', action)
  ctx.on('dispose', () => pending?.abort?.abort())
}
