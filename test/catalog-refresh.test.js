import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const peerModules = {
  '@deepseek-ai/cordis': 'export const symbols = { original: Symbol(), caller: Symbol() }',
  '@deepseek-ai/dsh-agent-loop': 'export class AgentLoop {}',
  '@deepseek-ai/dsh-command-compact': 'export function apply() {}',
  '@deepseek-ai/dsh-compaction-basic': 'export class BasicCompactionEngine {}',
  '@deepseek-ai/dsh-credentials': 'export function credentialKey(name, kind) { return name + ":" + kind }',
  '@deepseek-ai/dsh-llm': [
    'export class LlmAdapter {}',
    'export class LlmError extends Error {',
    '  constructor(message, code) { super(message); this.code = code; this.failure = { code, message } }',
    '  static fromFailure(failure) { return new LlmError(failure.message, failure.code) }',
    '}',
    'export const attributionHeaders = () => ({})',
    'export const isContextWindowExceededError = () => false',
    'export const isAgentLoopRequest = () => true',
  ].join('\n'),
  '@deepseek-ai/dsh-session': 'export function appendPluginRecord() {}',
  '@deepseek-ai/dsh-session-store': 'export function appendPluginRecord() {}',
  '@deepseek-ai/dsh-session-title-all-prompts-llm': 'export function apply() {}',
  '@deepseek-ai/dsh-session-title-first-prompt-llm': 'export function apply() {}',
  '@deepseek-ai/schemastery': 'export default { object: () => ({}), boolean: () => ({ default: () => true }) }',
}
const protectedData = 'export const windowsProtection = { seal: async data => Buffer.from(data), open: async data => Buffer.from(data) }'
const dataUrl = source => 'data:text/javascript,' + encodeURIComponent(source)
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (Object.hasOwn(peerModules, specifier)) return { shortCircuit: true, url: dataUrl(peerModules[specifier]) }
    if (specifier === './protected-data.js' && context.parentURL?.endsWith('/src/accounts.js')) {
      return { shortCircuit: true, url: dataUrl(protectedData) }
    }
    return next(specifier, context)
  },
})

const { apply, ChatGptPlanAdapter } = await import('../src/index.js')
const { Accounts } = await import('../src/accounts.js')
const { CatalogStore } = await import('../src/catalog-store.js')
const { SiwcError, issuer, resource } = await import('../src/http.js')
const { normalizeCatalogEntries } = await import('../src/models.js')
const { planScope } = await import('../src/oauth.js')

const flush = () => new Promise(resolve => setImmediate(resolve))
const target = { registrationId: 'registration-1', connectionId: 'connection-1' }
const discovery = `${issuer}/.well-known/openid-configuration`

function adapterFixture({ account, access, fetcher }) {
  const accessCalls = []
  const revisions = []
  const accounts = {
    async catalogAccount() { return account },
    async access(expected, signal, rejectedAccess) {
      accessCalls.push({ expected, rejectedAccess, signal })
      return access()
    },
    ensureRevision(revision) { revisions.push(revision) },
  }
  const adapter = new ChatGptPlanAdapter({
    accounts, local: null, fetcher, attachments: () => undefined,
    sessionFor: () => undefined, assertSource: () => {}, canPrepare: () => true,
    announceModels: () => {}, reportDiagnostic: () => {},
  })
  return { adapter, accessCalls, revisions, accounts }
}

function credentialsFixture() {
  const records = new Map()
  let tail = Promise.resolve()
  return {
    records,
    readRecord: async key => records.get(key),
    modifyRecord(key, update) {
      const operation = tail.then(async () => {
        const next = await update(records.get(key))
        if (next !== undefined) records.set(key, next)
        return records.get(key)
      })
      tail = operation.catch(() => undefined)
      return operation
    },
  }
}

async function until(check, label = 'condition') {
  for (let index = 0; index < 100; index++) {
    if (await check()) return
    await flush()
  }
  assert.fail('Timed out waiting for ' + label)
}

test('background discovery refreshes an expiring token before requesting the catalog', async () => {
  const now = Date.now()
  const initial = {
    registrationId: 'registration-1', connectionId: 'connection-1', revision: 3,
    tokens: { access: 'expiring-access', expiresAt: now - 1 },
  }
  const refreshed = { ...initial, tokens: { access: 'fresh-access', expiresAt: now + 600_000 } }
  const fetches = []
  const { adapter, accessCalls, revisions } = adapterFixture({
    account: initial,
    access: async () => refreshed,
    fetcher: async (url, options) => {
      fetches.push([url, options.headers.authorization])
      return Response.json({ models: [{ visibility: 'list', slug: 'fresh-model' }] })
    },
  })
  await adapter.discoverCatalog(target)
  assert.deepEqual(accessCalls.map(call => [call.expected.tokens.access, call.rejectedAccess]), [['expiring-access', undefined]])
  assert.deepEqual(fetches, [[`${resource}/models`, 'Bearer fresh-access']])
  assert.deepEqual(revisions, [3])
  assert.ok(adapter.catalog.cached('connection-1').models.has('fresh-model'))
  adapter.catalog.close()
})

for (const [label, body] of [
  ['invalid_token', { error: { code: 'invalid_token' } }],
  ['HTTP_401', { detail: 'token_expired' }],
  ['unauthorized', { error: { code: 'unauthorized' } }],
]) {
  test(`background discovery retries once after a ${label} catalog response`, async () => {
    const initial = {
      registrationId: 'registration-1', connectionId: 'connection-1', revision: 1,
      tokens: { access: 'old-access', expiresAt: Date.now() + 600_000 },
    }
    const refreshed = { ...initial, tokens: { access: 'new-access', expiresAt: Date.now() + 600_000 } }
    const fetches = []
    const { adapter, accessCalls, revisions } = adapterFixture({
      account: initial,
      access: async () => refreshed,
      fetcher: async (_url, options) => {
        fetches.push(options.headers.authorization)
        if (fetches.length === 1) return Response.json(body, { status: 401 })
        return Response.json({ models: [{ visibility: 'list', slug: 'recovered-model' }] })
      },
    })
    await adapter.discoverCatalog(target)
    assert.deepEqual(fetches, ['Bearer old-access', 'Bearer new-access'])
    assert.equal(accessCalls.length, 1)
    assert.equal(accessCalls[0].rejectedAccess, 'old-access')
    assert.deepEqual(revisions, [1])
    assert.ok(adapter.catalog.cached('connection-1').models.has('recovered-model'))
    adapter.catalog.close()
  })
}

test('background discovery defers when refreshed credentials are still unauthorized', async () => {
  const initial = {
    registrationId: 'registration-1', connectionId: 'connection-1', revision: 1,
    tokens: { access: 'old-access', expiresAt: Date.now() + 600_000 },
  }
  const refreshed = { ...initial, tokens: { access: 'new-access', expiresAt: Date.now() + 600_000 } }
  const fetches = []
  const { adapter, accessCalls } = adapterFixture({
    account: initial,
    access: async () => refreshed,
    fetcher: async (_url, options) => {
      fetches.push(options.headers.authorization)
      return Response.json({ error: { code: 'invalid_token' } }, { status: 401 })
    },
  })
  await assert.rejects(adapter.discoverCatalog(target), { code: 'CATALOG_REFRESH_DEFERRED' })
  assert.deepEqual(fetches, ['Bearer old-access', 'Bearer new-access'])
  assert.equal(accessCalls.length, 1)
  adapter.catalog.close()
})

test('background refresh keeps account errors and transient HTTP failures distinct from deferred ones', async () => {
  const now = Date.now()
  const initial = {
    registrationId: 'registration-1', connectionId: 'connection-1', revision: 1,
    tokens: { access: 'expiring-access', expiresAt: now - 1 },
  }
  const passthrough = [
    new SiwcError('ACCOUNT_CHANGED', 'Changed'),
    new SiwcError('SIGN_IN_REQUIRED', 'Sign in'),
    new SiwcError('REAUTH_REQUIRED', 'Reauthorize'),
    ...[429, 500, 502, 503, 504].map(status => new SiwcError(`HTTP_${status}`, 'Transient', { status })),
  ]
  for (const error of passthrough) {
    const { adapter } = adapterFixture({
      account: initial,
      access: async () => { throw error },
      fetcher: async () => assert.fail('Unexpected catalog request'),
    })
    await assert.rejects(adapter.discoverCatalog(target), failure => failure === error)
    adapter.catalog.close()
  }
  const deferred = [
    new SiwcError('CREDENTIAL_STORAGE_UNAVAILABLE', 'Storage unavailable'),
    new SiwcError('HTTP_400', 'Bad request', { status: 400 }),
    new TypeError('network failed'),
  ]
  for (const error of deferred) {
    const { adapter } = adapterFixture({
      account: initial,
      access: async () => { throw error },
      fetcher: async () => assert.fail('Unexpected catalog request'),
    })
    await assert.rejects(adapter.discoverCatalog(target), { code: 'CATALOG_REFRESH_DEFERRED' })
    adapter.catalog.close()
  }
})

test('settings catalog reads refresh once on a catalog unauthorized response', async () => {
  const controller = new AbortController()
  const initial = {
    registrationId: 'registration-1', connectionId: 'connection-1', revision: 1,
    tokens: { access: 'old-access', expiresAt: Date.now() + 600_000 },
  }
  const refreshed = { ...initial, tokens: { access: 'new-access', expiresAt: Date.now() + 600_000 } }
  const accessCalls = []
  const fetches = []
  const accounts = {
    async requestSignal() { return controller.signal },
    async access(expected, signal, rejectedAccess) {
      accessCalls.push({ expected, signal, rejectedAccess })
      return refreshed
    },
  }
  const adapter = new ChatGptPlanAdapter({
    accounts, local: null,
    fetcher: async (_url, options) => {
      fetches.push(options.headers.authorization)
      if (fetches.length === 1) return Response.json({ detail: 'token_expired' }, { status: 401 })
      return Response.json({ models: [{ visibility: 'list', slug: 'settings-model' }] })
    },
    attachments: () => undefined, sessionFor: () => undefined, assertSource: () => {},
    canPrepare: () => true, announceModels: () => {}, reportDiagnostic: () => {},
  })
  const models = await adapter.readCatalog(initial, undefined, false)
  assert.deepEqual(fetches, ['Bearer old-access', 'Bearer new-access'])
  assert.equal(accessCalls.length, 1)
  assert.equal(accessCalls[0].rejectedAccess, 'old-access')
  assert.ok(models.has('settings-model'))
  adapter.catalog.close()
})

test('plugin apply warms the catalog from disk, publishes updates, and cleans up on sign out', async t => {
  const credentials = credentialsFixture()
  const key = 'dsh-gpt-kit:chatgpt-plan'
  const catalogKey = 'dsh-gpt-kit:catalog'
  const seed = new Accounts({
    credentials, key, installationKey: 'dsh-gpt-kit:installation',
    login: async () => ({
      clientId: 'synthetic-client', subject: 'synthetic-user', idToken: 'synthetic-id',
      tokens: { access: 'synthetic-access', refresh: 'synthetic-refresh', scopes: [planScope, 'resource.invoke'], expiresAt: Date.now() + 600_000 },
    }),
  })
  await seed.signIn({ signal: new AbortController().signal, notify() {} })
  const view = await seed.view()
  const registration = view.registrations.find(account => account.id === view.active)
  const catalogStore = new CatalogStore(credentials, catalogKey)
  await catalogStore.save(registration.id, registration.connectionId, normalizeCatalogEntries({ models: [
    { visibility: 'list', slug: 'persisted-model', display_name: 'Persisted' },
  ] }))

  const network = Promise.withResolvers()
  const networkCalls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    const endpoint = String(url)
    networkCalls.push(endpoint)
    if (endpoint === discovery) {
      return Response.json({ issuer, revocation_endpoint: `${issuer}/api/accounts/oauth/revoke` })
    }
    if (endpoint === `${issuer}/api/accounts/oauth/revoke`) return new Response(null, { status: 200 })
    if (endpoint === `${resource}/models`) return network.promise
    throw new Error('Unexpected network request: ' + endpoint)
  }
  t.after(() => { globalThis.fetch = originalFetch })

  const events = []
  const handlers = []
  const routes = new Map()
  const host = {
    connection: { fetch: { register: route => { routes.set(route.path, route.fetch); return () => {} } } },
    on() {},
  }
  let adapter
  const ctx = {
    credentials,
    sessions: new Map(),
    logger: { warn() {} },
    get() { return undefined },
    on(name, callback) { handlers.push([name, callback]) },
    effect(callback) { return callback() },
    inject(names, callback) { if (names.includes('connection')) callback(host) },
    emit(name, ...args) { events.push([name, ...args]) },
    llm: {
      registerAdapter(ids, value) {
        assert.deepEqual(ids, ['chatgpt-plan'])
        adapter = value
        return () => {}
      },
    },
  }
  apply(ctx, {})
  await until(() => events.some(event => event[0] === 'llm/models-updated'), 'hydration announcement')
  assert.deepEqual(events[0], ['llm/models-updated', 'chatgpt-plan'])
  assert.deepEqual((await adapter.listModels()).map(model => model.id), ['persisted-model'])

  await until(() => networkCalls.includes(`${resource}/models`), 'background refresh')
  const models = await adapter.listModels()
  assert.deepEqual(models.map(model => model.id), ['persisted-model'])
  network.resolve(Response.json({ models: [{ visibility: 'list', slug: 'live-model', display_name: 'Live' }] }))
  await until(() => events.filter(event => event[0] === 'llm/models-updated').length >= 2, 'refresh announcement')
  assert.deepEqual((await adapter.listModels()).map(model => model.id), ['live-model'])
  await until(async () => (await catalogStore.read(registration.id, registration.connectionId))?.entries.some(entry => entry.id === 'live-model'))

  const actionUrl = new URL('http://localhost/api/dsh-gpt-kit/action')
  const signOut = await routes.get(actionUrl.pathname)(new Request(actionUrl, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-gpt-kit': 'settings' },
    body: JSON.stringify({ action: 'signout', id: registration.id, connectionId: registration.connectionId }),
  }))
  assert.equal(signOut.status, 200)
  assert.equal(await catalogStore.read(registration.id, registration.connectionId), undefined)
  assert.equal(adapter.catalog.cached(registration.connectionId), undefined)
  const statusUrl = new URL('http://localhost/api/dsh-gpt-kit/status')
  await until(async () => {
    const response = await routes.get(statusUrl.pathname)(new Request(statusUrl))
    return (await response.json()).outcome === 'DISCONNECTED'
  }, 'sign-out completion')

  const dispose = handlers.find(([name]) => name === 'dispose')?.[1]
  await dispose?.()
})

test('plugin apply performs zero network requests and emits no models when no account is connected', async t => {
  const credentials = credentialsFixture()
  const originalFetch = globalThis.fetch
  let fetches = 0
  globalThis.fetch = async () => {
    fetches++
    throw new Error('Unexpected network request')
  }
  t.after(() => { globalThis.fetch = originalFetch })
  const events = []
  const handlers = []
  let adapter
  const ctx = {
    credentials,
    sessions: new Map(),
    logger: { warn() {} },
    get() { return undefined },
    on(name, callback) { handlers.push([name, callback]) },
    effect(callback) { return callback() },
    inject() {},
    emit(name, ...args) { events.push([name, ...args]) },
    llm: {
      registerAdapter(ids, value) {
        adapter = value
        return () => {}
      },
    },
  }
  apply(ctx, {})
  await flush()
  await flush()
  await flush()
  assert.equal(fetches, 0)
  assert.deepEqual(events, [])
  assert.deepEqual(await adapter.listModels(), [])
  assert.equal(fetches, 0)
  assert.equal(await adapter.cachedModel('any-model'), undefined)
  assert.equal(fetches, 0)
  const dispose = handlers.find(([name]) => name === 'dispose')?.[1]
  await dispose?.()
})

function connectedAdapterFixture() {
  const credentials = credentialsFixture()
  const announcements = { count: 0 }
  let adapter
  let fetches = 0
  let logins = 0
  const accounts = new Accounts({
    credentials, key: 'account', installationKey: 'installation',
    login: async ({ clientId }) => ({
      clientId: clientId ?? `synthetic-client-${++logins}`, subject: 'synthetic-user', idToken: 'synthetic-id',
      tokens: { access: 'synthetic-access', refresh: 'synthetic-refresh', scopes: [planScope, 'resource.invoke'], expiresAt: Date.now() + 600_000 },
    }),
    fetcher: async url => {
      if (url === discovery) return Response.json({ issuer, revocation_endpoint: `${issuer}/api/accounts/oauth/revoke` })
      return new Response(null, { status: 200 })
    },
    onDisconnect: async id => {
      adapter.catalog.clearRegistration(id)
      await catalogStore.remove(id)
    },
  })
  const catalogStore = new CatalogStore(credentials, 'catalog',
    (registrationId, connectionId) => accounts.isCurrentActiveConnection(registrationId, connectionId))
  adapter = new ChatGptPlanAdapter({
    accounts, local: null,
    fetcher: async () => {
      fetches++
      return Response.json({ models: [] })
    },
    attachments: () => undefined, sessionFor: () => undefined, assertSource: () => {},
    canPrepare: () => true, announceModels: () => { announcements.count++ }, reportDiagnostic: () => {},
    catalogStore,
  })
  return { credentials, accounts, catalogStore, adapter, announcements, fetches: () => fetches }
}

function holdCatalogReads(catalogStore) {
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  const original = catalogStore.read.bind(catalogStore)
  catalogStore.read = async (...args) => {
    started.resolve()
    await release.promise
    return original(...args)
  }
  return { started: started.promise, release: () => release.resolve() }
}

test('listModels rechecks the account revision after hydration before starting discovery', async () => {
  const gate = Promise.withResolvers()
  let fetches = 0
  let revision = 1
  const account = {
    registrationId: 'registration-stale', connectionId: 'connection-stale', revision: 1,
    tokens: { access: 'access' },
  }
  const accounts = {
    async catalogAccount() { return { ...account } },
    ensureRevision(value) {
      if (value !== revision) throw new SiwcError('ACCOUNT_CHANGED', 'The ChatGPT connection changed.')
    },
  }
  const adapter = new ChatGptPlanAdapter({
    accounts, local: { async read() { return { settings: {}, hiddenModels: () => new Set() } } },
    fetcher: async () => {
      fetches++
      return Response.json({ models: [{ visibility: 'list', slug: 'live' }] })
    },
    attachments: () => undefined, sessionFor: () => undefined, assertSource: () => {},
    canPrepare: () => true, announceModels: () => {}, reportDiagnostic: () => {},
    catalogStore: { async read() { return gate.promise }, async save() {} },
  })
  const listing = adapter.listModels()
  await flush()
  revision = 2
  gate.resolve({ updatedAt: 1, entries: normalizeCatalogEntries({ models: [{ visibility: 'list', slug: 'stale' }] }) })
  assert.deepEqual(await listing, [])
  await flush()
  assert.equal(fetches, 0)
  assert.equal(adapter.catalog.discovery, undefined)
  adapter.catalog.close()
})

test('warmup ignores an obsolete account after select during hydration', async () => {
  const fixture = connectedAdapterFixture()
  const session = { signal: new AbortController().signal, notify() {} }
  await fixture.accounts.signIn(session)
  await fixture.accounts.signIn(session, { addAccount: true })
  const view = await fixture.accounts.view()
  const active = view.registrations.find(account => account.id === view.active)
  const other = view.registrations.find(account => account.id !== view.active)
  await fixture.catalogStore.save(active.id, active.connectionId, [{ id: 'persisted', name: 'Persisted' }])
  const hold = holdCatalogReads(fixture.catalogStore)
  const warming = fixture.adapter.warmup()
  await hold.started
  await fixture.accounts.select(other.id)
  await fixture.adapter.catalog.reconcileDiscovery(() => fixture.accounts.catalogAccount())
  hold.release()
  await warming
  assert.equal(fixture.announcements.count, 0)
  assert.equal(fixture.fetches(), 0)
  assert.equal(fixture.adapter.catalog.discovery, undefined)
  assert.equal(fixture.adapter.catalog.cached(active.connectionId), undefined)
  fixture.adapter.catalog.close()
})

test('warmup ignores a disconnected account after sign out during hydration', async () => {
  const fixture = connectedAdapterFixture()
  const session = { signal: new AbortController().signal, notify() {} }
  await fixture.accounts.signIn(session)
  const view = await fixture.accounts.view()
  const registration = view.registrations.find(account => account.id === view.active)
  await fixture.catalogStore.save(registration.id, registration.connectionId, [{ id: 'persisted', name: 'Persisted' }])
  const hold = holdCatalogReads(fixture.catalogStore)
  const warming = fixture.adapter.warmup()
  await hold.started
  await fixture.accounts.signOut(session, { id: registration.id, connectionId: registration.connectionId })
  hold.release()
  await warming
  assert.equal(fixture.announcements.count, 0)
  assert.equal(fixture.fetches(), 0)
  assert.equal(fixture.adapter.catalog.discovery, undefined)
  assert.equal(fixture.adapter.catalog.cached(registration.connectionId), undefined)
  assert.equal(await fixture.catalogStore.read(registration.id, registration.connectionId), undefined)
  fixture.adapter.catalog.close()
})

process.on('exit', () => hooks.deregister())
