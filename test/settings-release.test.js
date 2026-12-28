import assert from 'node:assert/strict'
import test from 'node:test'
import { Accounts } from '../src/accounts.js'
import { issuer } from '../src/http.js'
import { LocalSettings } from '../src/local-settings.js'
import { planScope } from '../src/oauth.js'
import { registerSettingsApi, registerUnavailableSettings } from '../src/settings-api.js'

const headers = { 'content-type': 'application/json', 'x-dsh-gpt-kit': 'settings' }
const origin = 'http://localhost/api/dsh-gpt-kit/'
const session = { signal: new AbortController().signal, notify() {} }

function fixture() {
  const records = new Map()
  const credentials = {
    async readRecord(key) { return records.get(key) },
    async modifyRecord(key, update) {
      const next = await update(records.get(key))
      if (next !== undefined) records.set(key, next)
      return records.get(key)
    },
  }
  const protection = { seal: async data => Buffer.from(data), open: async data => Buffer.from(data) }
  const logins = []
  const networkCalls = []
  const catalogReads = []
  let catalogUpdates = 0

  function reopen() {
    const accounts = new Accounts({
      credentials, key: 'account', installationKey: 'installation', protection,
      async login(options) {
        const clientId = options.clientId ?? `registration-${logins.length + 1}`
        const expiresAt = Date.now() + (clientId === 'registration-2' ? 15_000 : 600_000)
        logins.push({ clientId, hostId: options.hostId, requestConsent: options.requestConsent })
        return {
          clientId, subject: 'synthetic-user', email: 'user@example.test', idToken: 'fixture',
          tokens: { access: 'fixture', refresh: 'fixture', scopes: [planScope, 'resource.invoke'], expiresAt },
        }
      },
      async fetcher(url) {
        networkCalls.push(url)
        assert.equal(url, `${issuer}/api/accounts/oauth/token`)
        return Response.json({ error: 'invalid_grant' }, { status: 400 })
      },
    })
    const local = new LocalSettings(credentials, 'settings')
    const routes = new Map()
    registerSettingsApi({ connection: { fetch: { register: route => routes.set(route.path, route.fetch) } }, on() {} }, {
      accounts, local,
      announceModelsChanged() { catalogUpdates++ },
      async readCatalog(account, _signal, refresh) {
        catalogReads.push([account.registrationId, account.connectionId, refresh])
        return new Map([['fixture', { id: 'fixture', name: 'Fixture' }]])
      },
    })
    function call(path, options, peer) {
      const url = new URL(path, origin)
      return routes.get(url.pathname)(new Request(url, options), peer)
    }
    return { accounts, local, call, action: input => call('action', { method: 'POST', headers, body: JSON.stringify(input) }) }
  }

  return { ...reopen(), reopen, records, logins, networkCalls, catalogReads, updates: () => catalogUpdates }
}

async function activeTarget(accounts) {
  const view = await accounts.view()
  const active = view.registrations.find(account => account.id === view.active)
  return { registrationId: active.id, connectionId: active.connectionId }
}

test('unavailable settings declare buffered bodies and reject non-owner peers', async () => {
  let route
  registerUnavailableSettings({ connection: { fetch: { register: value => { route = value } } } }, 'PROFILE_DISABLED')
  assert.equal(route.path, '/api/dsh-gpt-kit/status')
  assert.deepEqual(route.methods, ['GET'])
  assert.equal(route.requestBody, 'buffered')
  const request = new Request('http://localhost/api/dsh-gpt-kit/status')
  for (const peer of [undefined, { principal: { kind: 'owner' } }]) {
    const response = await route.fetch(request, peer)
    assert.equal(response.status, 503)
    assert.deepEqual(await response.json(), { error: 'PROFILE_DISABLED' })
  }
  for (const peer of [{ principal: { kind: 'share-viewer' } }, { principal: { kind: 'guest' } }, {}]) {
    const response = await route.fetch(request, peer)
    assert.equal(response.status, 403)
    assert.deepEqual(await response.json(), { error: 'FORBIDDEN' })
  }
})

test('settings routes reject non-owner peers while preserving owner and legacy access', async () => {
  const state = fixture()
  await state.accounts.signIn(session)
  const calls = [
    ['status', {}],
    ['usage-limit', {}],
    ['models', {}],
    ['action', { method: 'POST', headers, body: JSON.stringify({ action: 'cancel' }) }],
  ]
  for (const [path, options] of calls) {
    for (const peer of [undefined, { principal: { kind: 'owner' } }]) {
      const response = await state.call(path, options, peer)
      assert.equal(response.status, 200, path)
    }
    for (const peer of [{ principal: { kind: 'share-viewer' } }, { principal: { kind: 'guest' } }]) {
      const response = await state.call(path, options, peer)
      assert.equal(response.status, 403, path)
      assert.deepEqual(await response.json(), { error: 'FORBIDDEN' })
    }
  }
})

test('stale model settings cannot refresh or mark the newly selected account expired', async () => {
  const state = fixture()
  const otherHost = state.reopen()
  await state.accounts.signIn(session)
  const first = await activeTarget(state.accounts)
  const targetQuery = target => new URLSearchParams({ ...target, refresh: '1' })
  assert.equal((await state.call('models?' + targetQuery(first))).status, 200)
  assert.deepEqual(state.catalogReads, [[first.registrationId, first.connectionId, true]])

  await otherHost.accounts.signIn(session, { addAccount: true })
  const second = await activeTarget(otherHost.accounts)
  const before = state.records.get('account')
  for (const stale of [first, { ...first, connectionId: second.connectionId }]) {
    const staleRefresh = await state.call('models?' + targetQuery(stale))
    assert.equal(staleRefresh.status, 409)
    assert.deepEqual(await staleRefresh.json(), { error: 'ACCOUNT_CHANGED' })
    const staleVisibility = await state.action({ action: 'model-visibility', ...stale, modelId: 'fixture', visible: false })
    assert.equal(staleVisibility.status, 409)
  }
  for (const query of ['refresh=1', 'refresh=1&registrationId=' + first.registrationId, 'connectionId=invalid']) {
    assert.equal((await state.call('models?' + query)).status, 400)
  }
  assert.equal(state.networkCalls.length, 0)
  assert.equal(state.catalogReads.length, 1)
  assert.equal(state.updates(), 1)
  assert.equal(state.records.get('account'), before)
  const view = await otherHost.accounts.view()
  assert.equal(view.registrations.find(account => account.id === second.registrationId).state, 'connected')

  assert.equal((await state.call('models?' + targetQuery(second))).status, 401)
  assert.equal(state.networkCalls.length, 1)
  const expired = await otherHost.accounts.view()
  assert.equal(expired.registrations.find(account => account.id === second.registrationId).state, 'expired')
})

test('settings OAuth requires explicit privacy confirmation for every entry point', async () => {
  const state = fixture()
  const initial = { action: 'signin', id: null, connectionId: null }
  for (const input of [initial, { ...initial, privacyAccepted: 'true' }, { action: 'new-account', privacyAccepted: false }]) {
    assert.equal((await state.action(input)).status, 400)
  }
  assert.equal(state.records.has('installation'), false)
  assert.equal(state.logins.length, 0)

  assert.equal((await state.action({ ...initial, privacyAccepted: true })).status, 200)
  const { registrationId: id, connectionId } = await activeTarget(state.accounts)
  const existing = { id, connectionId }
  assert.equal((await state.action({ action: 'signin', ...existing })).status, 400)
  assert.equal((await state.action({ action: 'enable-plan', ...existing })).status, 400)
  assert.equal(state.logins.length, 1)
  assert.match(state.logins[0].hostId, /^urn:uuid:/)

  assert.equal((await state.action({ action: 'enable-plan', ...existing, privacyAccepted: true })).status, 200)
  assert.equal(state.logins[1].requestConsent, true)
  assert.equal(state.logins[1].clientId, state.logins[0].clientId)
  assert.equal((await state.action({ action: 'new-account', privacyAccepted: true })).status, 200)
  assert.notEqual(state.logins[2].clientId, state.logins[0].clientId)
  assert.equal(state.logins[2].hostId, state.logins[0].hostId)
})

test('the composer usage status follows the active registration and shared resume', async () => {
  const state = fixture()
  const otherHost = state.reopen()
  const usage = async host => (await host.call('usage-limit')).json()
  assert.deepEqual(await usage(state), { connected: false, paused: false })
  await state.accounts.signIn(session)
  const first = await activeTarget(state.accounts)
  await state.local.limit(first.registrationId)
  assert.deepEqual(await usage(state), { connected: true, paused: true })
  assert.deepEqual(await usage(otherHost), { connected: true, paused: true })
  await otherHost.accounts.signIn(session, { addAccount: true })
  assert.deepEqual(await usage(state), { connected: true, paused: false })
  await otherHost.accounts.select(first.registrationId)
  const { registrationId: id, connectionId } = await activeTarget(otherHost.accounts)
  assert.deepEqual(await usage(state), { connected: true, paused: true })
  assert.equal((await otherHost.action({ action: 'resume', id, connectionId })).status, 200)
  assert.deepEqual(await usage(state), { connected: true, paused: false })
  assert.deepEqual(await usage(otherHost), { connected: true, paused: false })
})
