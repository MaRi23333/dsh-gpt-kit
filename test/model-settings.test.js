import assert from 'node:assert/strict'
import test from 'node:test'
import { Accounts } from '../src/accounts.js'
import { issuer } from '../src/http.js'
import { LocalSettings } from '../src/local-settings.js'
import { ModelCatalog } from '../src/models.js'
import { planScope } from '../src/oauth.js'
import { registerSettingsApi } from '../src/settings-api.js'

test('reads model capability variants and keeps undocumented fields unknown', async () => {
  let canReadImages = true
  const catalog = new ModelCatalog(async () => Response.json({ models: [
    { visibility: 'list', slug: 'new', display_name: 'New model', context_window: 240_000,
      input_modalities: ['text', 'image', 'audio'], supports_search_tool: true, supports_reasoning_summary_parameter: true,
      supported_reasoning_levels: [{ effort: 'minimal' }, 'medium', 'medium', { effort: 'max' }, 1, 'invalid'],
      reasoning_efforts: ['high'], default_reasoning_level: 'medium' },
    { visibility: 'list', slug: 'unknown', context_window: '240000', input_modalities: [true],
      supports_reasoning_summary_parameter: 'true' },
    { visibility: 'list', slug: 'gpt-6.2-sol', supported_reasoning_levels: [], input_modalities: ['text'],
      supports_reasoning_summary_parameter: false },
    { visibility: 'list', slug: 'legacy', reasoning_efforts: ['low', 'high'], default_reasoning_level: 'max',
      supports_reasoning_summaries: true },
    { visibility: 'list', slug: 'default-only', default_reasoning_level: 'high' },
    { visibility: 'list', slug: 'new' },
    { visibility: 'hidden', slug: 'invisible' },
  ] }), () => canReadImages)
  const account = { connectionId: 'synthetic-model-catalog', tokens: { access: 'synthetic-token' } }
  const models = await catalog.read(account)
  assert.deepEqual([...models.keys()], ['new', 'unknown', 'gpt-6.2-sol', 'legacy', 'default-only'])
  for (const model of models.values()) assert.equal(Object.hasOwn(model, 'webSearch'), false)
  assert.deepEqual(models.get('new').inputModalities, ['text', 'image'])
  assert.equal(models.get('new').context.contextWindow, 240_000)
  assert.equal(models.get('new').reasoningSummary, true)
  assert.deepEqual(models.get('new').reasoning.efforts.map(effort => effort.id), ['minimal', 'medium', 'max'])
  assert.equal(models.get('new').reasoningDefaultEffort, 'medium')
  assert.equal(models.get('new').reasoning.defaultEffort, undefined)
  for (const key of ['inputModalities', 'context', 'reasoning', 'reasoningSummary']) {
    assert.equal(models.get('unknown')[key], undefined)
  }
  assert.deepEqual(models.get('gpt-6.2-sol').inputModalities, ['text'])
  assert.equal(models.get('gpt-6.2-sol').reasoning, undefined)
  assert.equal(models.get('gpt-6.2-sol').reasoningSummary, false)
  assert.deepEqual(models.get('legacy').reasoning.efforts.map(effort => effort.id), ['low', 'high'])
  assert.equal(models.get('legacy').reasoningDefaultEffort, undefined)
  assert.equal(models.get('legacy').reasoningSummary, true)
  assert.equal(models.get('default-only').reasoningDefaultEffort, 'high')
  assert.equal(models.get('default-only').reasoning, undefined)

  canReadImages = false
  assert.deepEqual((await catalog.read(account)).get('new').inputModalities, ['text'])
})

test('native discovery serves a local snapshot while loading once and drops an obsolete connection', async () => {
  const first = { connectionId: 'connection-a', tokens: { access: 'a' } }
  const second = { connectionId: 'connection-b', tokens: { access: 'b' } }
  const advertised = slug => Response.json({ models: [{ slug, visibility: 'list' }] })
  const requests = []
  const catalog = new ModelCatalog((_url, { signal }) => new Promise(resolve => requests.push({ signal, resolve })))
  const load = (connection, signal) => catalog.read(connection, signal)
  let announcements = 0
  let publish
  const published = new Promise(resolve => { publish = resolve })
  const announce = () => { announcements++; publish() }

  assert.equal(catalog.discover(first, load, announce), undefined)
  assert.equal(catalog.discover(first, load, announce), undefined)
  assert.equal(requests.length, 1)
  requests[0].resolve(advertised('first-model'))
  await published
  assert.deepEqual([...catalog.discover(first, load, announce).keys()], ['first-model'])

  catalog.cached(first.connectionId).expiresAt = 0
  assert.deepEqual([...catalog.discover(first, load, announce).keys()], ['first-model'])
  assert.equal(requests.length, 2)
  assert.equal(catalog.discover(second, load, announce), undefined)
  assert.equal(requests.length, 3)
  assert.equal(requests[1].signal.aborted, true)
  requests[2].resolve(advertised('second-model'))
  await new Promise(resolve => setImmediate(resolve))
  requests[1].resolve(advertised('obsolete-model'))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(announcements, 2)
  assert.equal(catalog.cached(first.connectionId), undefined)
  assert.deepEqual([...catalog.discover(second, load, announce).keys()], ['second-model'])
  assert.equal(catalog.discover(undefined, load, announce), undefined)
})

test('a slower catalog read cannot overwrite a newer successful settings refresh', async () => {
  const account = { connectionId: 'fixture-registration', tokens: { access: 'fixture-token' } }
  const requests = []
  const catalog = new ModelCatalog(() => new Promise(resolve => requests.push(resolve)))
  const olderRead = catalog.read(account)
  const laterRefresh = catalog.read(account, undefined, true)
  const complete = slug => Response.json({ models: [{ slug, visibility: 'list' }] })

  requests[1](complete('new-model'))
  await laterRefresh
  requests[0](complete('old-model'))
  await olderRead
  assert.deepEqual([...catalog.cached(account.connectionId).models.keys()], ['new-model'])
})

test('a disposed catalog cancels discovery and refuses to restart it', async () => {
  const account = { connectionId: 'closing-catalog' }
  const catalog = new ModelCatalog(() => { throw new Error('Unexpected network request') })
  let signal
  let loads = 0
  const load = (_account, requestSignal) => {
    signal = requestSignal
    loads++
    return new Promise(resolve => requestSignal.addEventListener('abort', resolve, { once: true }))
  }
  const announce = () => { assert.fail('A closed catalog announced new models') }
  catalog.discover(account, load, announce)
  catalog.close()
  assert.equal(signal.aborted, true)
  assert.equal(catalog.discover(account, load, announce), undefined)
  assert.equal(loads, 1)
  await new Promise(resolve => setImmediate(resolve))
})

test('validates picker visibility changes and stores them only for the selected registration', async () => {
  const retainedSettings = { automaticTitles: true, proxy: 'https://127.0.0.1:7897' }
  const records = new Map([['settings', { kind: 'grant', payload: { version: 1, settings: retainedSettings } }]])
  let waitForSettingsWrite
  const credentials = {
    readRecord: async key => records.get(key),
    async modifyRecord(key, update) {
      if (key === 'settings') await waitForSettingsWrite?.()
      const next = await update(records.get(key))
      if (next !== undefined) records.set(key, next)
      return records.get(key)
    },
  }
  const protection = { seal: async data => Buffer.from(data), open: async data => Buffer.from(data) }
  let registrations = 0
  const accounts = new Accounts({
    credentials, key: 'account', installationKey: 'installation', protection,
    login: async () => ({
      clientId: `synthetic-registration-${++registrations}`, subject: 'synthetic-user', idToken: 'fixture',
      tokens: { access: 'fixture', refresh: 'fixture', scopes: [planScope, 'resource.invoke'], expiresAt: Date.now() + 600_000 },
    }),
  })
  const local = new LocalSettings(credentials, 'settings')
  assert.deepEqual((await local.read()).settings, retainedSettings)
  await assert.rejects(local.configure({ webSearch: true }), { code: 'INVALID_SETTINGS' })
  const paths = new Map()
  let announcements = 0
  registerSettingsApi({ connection: { fetch: { register: route => paths.set(route.path, route.fetch) } }, on() {} }, {
    accounts, local, announceModelsChanged: () => { announcements++ },
    readCatalog: async () => new Map([['latest', { id: 'latest', name: 'Latest' }], ['older', { id: 'older', name: 'Older' }]]),
  })
  const withPath = (path, options) => {
    const route = '/api/dsh-gpt-kit/' + path
    return paths.get(route)(new Request('http://localhost' + route, options))
  }
  const getModels = async () => (await withPath('models')).json()
  const change = (view, patch, headers = { 'content-type': 'application/json', 'x-dsh-gpt-kit': 'settings' }) =>
    withPath('action', { method: 'POST', headers, body: JSON.stringify({
      action: 'model-visibility', registrationId: view.registrationId, connectionId: view.connectionId, modelId: 'latest', visible: false, ...patch,
    }) })
  const session = { signal: new AbortController().signal, notify() {} }

  await accounts.signIn(session)
  const first = await getModels()
  assert.deepEqual(first.models.map(model => [model.id, model.visible]), [['latest', true], ['older', true]])
  assert.equal(first.models[0].imageInput, undefined)
  assert.equal((await change(first, {}, { 'content-type': 'application/json' })).status, 415)
  for (const patch of [{ modelId: 'not-listed' }, { visible: 'false' }, { extra: true }, { connectionId: 'invalid' }]) {
    assert.equal((await change(first, patch)).status, 400)
  }
  assert.equal(announcements, 0)
  assert.equal((await change(first)).status, 200)
  assert.deepEqual((await getModels()).models.map(model => model.visible), [false, true])
  assert.deepEqual(records.get('settings').payload.settings, retainedSettings)
  assert.equal(announcements, 1)

  await accounts.signIn(session, { addAccount: true })
  const second = await getModels()
  assert.notEqual(first.registrationId, second.registrationId)
  assert.deepEqual(second.models.map(model => model.visible), [true, true])
  assert.equal((await change(first)).status, 409)
  assert.equal((await change(second, { registrationId: first.registrationId })).status, 409)

  const writing = Promise.withResolvers()
  const release = Promise.withResolvers()
  waitForSettingsWrite = () => { writing.resolve(); return release.promise }
  const pending = change(second)
  await writing.promise
  try { await accounts.select(first.registrationId) } finally { release.resolve() }
  assert.equal((await pending).status, 409)
  waitForSettingsWrite = undefined
  assert.equal(announcements, 1)
  const reopened = new LocalSettings(credentials, 'settings')
  const saved = await reopened.read()
  assert.deepEqual([...reopened.hiddenModels(saved, second.registrationId)], [])
  assert.deepEqual([...reopened.hiddenModels(saved, first.registrationId)], ['latest'])
  assert.equal((await change(first, { visible: true })).status, 409)
  const returned = await getModels()
  assert.equal((await change(returned, { visible: true })).status, 200)
  assert.deepEqual((await getModels()).models.map(model => model.visible), [true, true])
  assert.equal(announcements, 2)
})

function settingsFixture(revoke = () => new Response(null, { status: 200 })) {
  const records = new Map()
  const revocations = []
  const modelReads = []
  let tail = Promise.resolve()
  let failSettingsWrite = false
  const credentials = {
    readRecord: async key => records.get(key),
    modifyRecord(key, update) {
      const operation = tail.then(async () => {
        const next = await update(records.get(key))
        if (next !== undefined) {
          if (key === 'settings' && failSettingsWrite) {
            failSettingsWrite = false
            throw new Error('Synthetic write failure')
          }
          records.set(key, next)
        }
        return records.get(key)
      })
      tail = operation.catch(() => undefined)
      return operation
    },
  }
  let issued = 0
  let announcements = 0
  const protection = { seal: async data => Buffer.from(data), open: async data => Buffer.from(data) }
  const login = async ({ clientId = `registration-${++issued}` }) => ({
    clientId, subject: 'synthetic-user', email: 'workspace@example.test', idToken: 'fixture',
    tokens: { access: 'synthetic-access', refresh: `refresh-${clientId}`, scopes: [planScope, 'resource.invoke'], expiresAt: Date.now() + 600_000 },
  })
  const fetcher = async (url, { body, signal }) => {
    if (url === `${issuer}/.well-known/openid-configuration`) {
      return Response.json({ issuer, revocation_endpoint: `${issuer}/fixture/revoke` })
    }
    assert.equal(url, `${issuer}/fixture/revoke`)
    revocations.push([body.get('client_id'), body.get('token')])
    return revoke(signal)
  }
  const session = { signal: new AbortController().signal, notify() {} }

  function reopen() {
    const accounts = new Accounts({ credentials, key: 'account', installationKey: 'installation', protection, login, fetcher,
      announce: () => { announcements++ } })
    const local = new LocalSettings(credentials, 'settings')
    const paths = new Map()
    registerSettingsApi({ connection: { fetch: { register: route => paths.set(route.path, route.fetch) } }, on() {} }, {
      accounts, local, announceModelsChanged: () => { announcements++ },
      readCatalog: async (account, _signal, refresh) => {
        modelReads.push([account.connectionId, refresh])
        return new Map([['fixture', { id: 'fixture', name: 'Fixture' }]])
      },
    })
    const route = (path, options) => {
      const url = new URL(`http://localhost/api/dsh-gpt-kit/${path}`)
      return paths.get(url.pathname)(new Request(url, options))
    }
    const action = (action, details) => route('action', { method: 'POST',
      headers: { 'content-type': 'application/json', 'x-dsh-gpt-kit': 'settings' },
      body: JSON.stringify({ action, ...(['signin', 'new-account', 'enable-plan'].includes(action) ? { privacyAccepted: true } : {}), ...details }) })
    return { accounts, local, route, action, status: async () => (await route('status')).json() }
  }

  return { ...reopen(), session, records, revocations, modelReads, reopen, announcements: () => announcements,
    failSettingsWrite: () => { failSettingsWrite = true } }
}

const registrationRef = account => ({ id: account.registrationId, connectionId: account.connectionId })

test('rejects account actions from a stale view without touching either connection', async () => {
  const fixture = settingsFixture()
  const { accounts, action, session, records, revocations, reopen } = fixture
  await accounts.signIn(session)
  const first = registrationRef(await accounts.access())
  await accounts.signIn(session, { addAccount: true })
  const second = registrationRef(await accounts.access())
  await accounts.select(first.id)
  const seen = registrationRef(await accounts.access())
  const otherView = reopen()
  assert.equal((await otherView.action('select', { id: second.id })).status, 200)
  const currentSignal = await accounts.requestSignal(await accounts.access())
  const before = records.get('account')
  accounts.login = () => assert.fail('The stale setup must not open an OAuth attempt.')
  for (const method of ['signout', 'signin', 'enable-plan']) {
    const stale = await action(method, seen)
    assert.equal(stale.status, 409)
    assert.deepEqual(await stale.json(), { error: 'ACCOUNT_CHANGED' })
  }
  assert.equal((await action('signout')).status, 400)
  assert.equal((await action('signin', { id: null, connectionId: null })).status, 409)
  assert.equal(records.get('account'), before)
  assert.equal(revocations.length, 0)
  assert.equal(currentSignal.aborted, false)
  await otherView.action('select', { id: first.id })
  const sameSlot = await action('signout', seen)
  assert.equal(sameSlot.status, 409)
  assert.equal(revocations.length, 0)
})

test('reauthorization checks its target again after the browser flow', async () => {
  const { accounts, action, status, session, records, reopen } = settingsFixture()
  await accounts.signIn(session)
  const first = registrationRef(await accounts.access())
  await accounts.signIn(session, { addAccount: true })
  const second = registrationRef(await accounts.access())
  await accounts.select(first.id)
  const seen = registrationRef(await accounts.access())
  const otherView = reopen()
  const approved = Promise.withResolvers()
  const login = accounts.login
  accounts.login = async options => {
    options.displayUrl('https://auth.openai.com/api/accounts/authorize')
    await approved.promise
    return login(options)
  }
  const started = await (await action('signin', seen)).json()
  assert.equal(started.pending, 'signin')
  assert.equal(Boolean(started.url), true)
  await otherView.action('select', { id: second.id })
  const before = records.get('account')
  approved.resolve()
  await new Promise(setImmediate)
  const result = await status()
  assert.equal(result.pending, null)
  assert.equal(result.outcome, 'ACCOUNT_CHANGED')
  assert.equal(result.active, second.id)
  assert.equal(records.get('account'), before)
})

test('an external token rotation keeps its stream until the connection changes', async () => {
  const { accounts, session, reopen } = settingsFixture()
  await accounts.signIn(session)
  const observer = reopen().accounts
  const original = await observer.access()
  const running = await observer.requestSignal(original)
  await accounts.update(async vault => {
    const live = await accounts.activeAccount(vault)
    vault.records[vault.active] = await accounts.seal({ ...live,
      tokens: { ...live.tokens, access: 'refreshed-access', refresh: 'refreshed-token' },
    })
  })
  await observer.credentialsChanged()
  assert.equal(running.aborted, false)
  assert.equal(observer.revision, original.revision)
  const refreshed = await observer.access(original)
  assert.equal(refreshed.tokens.access, 'refreshed-access')
  assert.equal(await observer.requestSignal(refreshed), running)

  await accounts.signOut(session, registrationRef(original))
  await observer.credentialsChanged()
  assert.equal(running.aborted, true)
  await assert.rejects(observer.requestSignal(original), { code: 'ACCOUNT_CHANGED' })
  await assert.rejects(observer.access(original), { code: 'ACCOUNT_CHANGED' })
})

test('active removal cancels requests, closes the mutation gate, and discards late usage writes', async () => {
  const revoking = Promise.withResolvers()
  const release = Promise.withResolvers()
  const fixture = settingsFixture(async signal => {
    revoking.resolve(signal)
    await release.promise
    return new Response(null, { status: 200 })
  })
  const { accounts, local, action, status, session, records, revocations } = fixture
  await accounts.signIn(session)
  const account = await accounts.access()
  const ref = registrationRef(account)
  const request = await accounts.requestSignal(account)
  const isCurrent = () => accounts.isCurrentRegistration(ref.id, ref.connectionId)
  await local.record(ref.id, { inputTokens: 4 }, isCurrent)
  await local.limit(ref.id, isCurrent)
  await local.setModelVisibility(ref.id, 'fixture', false, () => {})
  assert.equal((await action('remove', { ...ref, extra: true })).status, 400)
  assert.equal(request.aborted, false)

  const removing = action('remove', ref)
  const revocationSignal = await revoking.promise
  try {
    assert.equal(request.aborted, true)
    await assert.rejects(accounts.access(), { code: 'SIGN_IN_REQUIRED' })
    await assert.rejects(accounts.requestSignal(account), { code: 'ACCOUNT_CHANGED' })
    const view = await status()
    assert.equal(view.active, null)
    assert.equal(view.pending, 'remove')
    assert.equal(view.registrations[0].state, 'removing')
    assert.equal(fixture.announcements(), 2)
    for (const operation of ['signin', 'signout', 'select', 'remove', 'resume']) {
      const conflict = await action(operation, ref)
      assert.equal(conflict.status, 409)
      assert.deepEqual(await conflict.json(), { error: 'AUTHORIZATION_BUSY' })
    }
    const rename = await action('rename', { ...ref, nickname: 'Late rename' })
    assert.equal(rename.status, 409)
    assert.deepEqual(await rename.json(), { error: 'AUTHORIZATION_BUSY' })
    await action('cancel')
    assert.equal(revocationSignal.aborted, false)
    await local.record(ref.id, { inputTokens: 99 }, isCurrent)
    await local.limit(ref.id, isCurrent)
  } finally {
    release.resolve()
  }
  const result = await removing
  const view = await result.json()
  assert.equal(view.outcome, 'REMOVED')
  assert.equal(view.active, null)
  assert.deepEqual(view.registrations, [])
  assert.deepEqual(revocations, [['registration-1', 'refresh-registration-1']])
  assert.equal(accounts.decoded.has(ref.id), false)
  assert.deepEqual(records.get('account').payload.records, {})
  assert.deepEqual((await local.read()).usage, {})
  assert.deepEqual((await local.read()).hiddenModels, {})
  assert.equal(local.paused.has(ref.id), false)
  assert.equal((await action('resume', ref)).status, 409)
  await local.record(ref.id, { inputTokens: 11 }, isCurrent)
  await local.limit(ref.id, isCurrent)
  assert.deepEqual((await local.read()).usage, {})
})

test('non-active removal leaves the chosen account running and reports an unconfirmed revocation', async () => {
  const fixture = settingsFixture(() => new Response(null, { status: 400 }))
  const { accounts, local, action, session, revocations } = fixture
  await accounts.signIn(session)
  const first = await accounts.access()
  await local.record(first.registrationId, { inputTokens: 5 })
  await local.limit(first.registrationId)
  await local.setModelVisibility(first.registrationId, 'fixture', false, () => {})
  await accounts.signIn(session, { addAccount: true })
  const second = await accounts.access()
  await local.record(second.registrationId, { inputTokens: 42 })
  const request = await accounts.requestSignal(second)

  const result = await action('remove', registrationRef(first))
  assert.equal(result.status, 200)
  const view = await result.json()
  assert.equal(view.outcome, 'REMOVAL_REVOCATION_UNCONFIRMED')
  assert.equal(view.active, second.registrationId)
  assert.equal(view.registrations[0].connectionId, second.connectionId)
  assert.deepEqual(view.registrations.map(reg => reg.id), [second.registrationId])
  assert.equal(view.usage.inputTokens, 42)
  assert.equal(request.aborted, false)
  assert.equal(fixture.announcements(), 2)
  assert.equal((await accounts.access(second)).connectionId, second.connectionId)
  assert.equal(accounts.decoded.has(first.registrationId), false)
  assert.equal(local.paused.has(first.registrationId), false)
  assert.deepEqual(Object.keys((await local.read()).usage), [second.registrationId])
  assert.deepEqual((await local.read()).hiddenModels, {})
  assert.deepEqual(revocations, [['registration-1', 'refresh-registration-1']])
})

test('a decrypt already in progress cannot put a removed account back into the cache', async () => {
  const revoking = Promise.withResolvers()
  const revoke = Promise.withResolvers()
  const decrypt = Promise.withResolvers()
  const { accounts, action, session, records } = settingsFixture(() => {
    revoking.resolve()
    return revoke.promise
  })
  await accounts.signIn(session)
  const ref = registrationRef(await accounts.access())
  const sealed = records.get('account').payload.records[ref.id]
  const removing = action('remove', ref)
  await revoking.promise
  const open = accounts.protection.open
  const waiting = Promise.withResolvers()
  accounts.protection.open = async data => {
    if (data.toString('base64') === sealed) {
      waiting.resolve()
      await decrypt.promise
    }
    return open(data)
  }
  const former = accounts.open(ref.id, sealed)
  await waiting.promise
  revoke.resolve(new Response(null, { status: 200 }))
  try {
    assert.equal((await removing).status, 200)
  } finally {
    decrypt.resolve()
  }
  await former
  assert.equal(accounts.decoded.has(ref.id), false)
})

test('a failed settings write keeps an unselectable removal available for retry after reload', async () => {
  const fixture = settingsFixture()
  const { accounts, local, action, session, records, revocations } = fixture
  await accounts.signIn(session)
  const ref = registrationRef(await accounts.access())
  await local.record(ref.id, {})
  fixture.failSettingsWrite()
  const failure = await action('remove', ref)
  assert.equal(failure.status, 503)
  assert.deepEqual(await failure.json(), { error: 'REMOVAL_FAILED' })
  assert.deepEqual(revocations, [])

  const reopened = fixture.reopen()
  const view = await reopened.status()
  assert.equal(view.active, null)
  assert.equal(view.registrations[0].state, 'removing')
  assert.equal((await reopened.action('select', ref)).status, 409)
  assert.equal(await reopened.accounts.isCurrentRegistration(ref.id, ref.connectionId), false)
  const retry = await reopened.action('remove', ref)
  assert.equal((await retry.json()).outcome, 'REMOVED')
  assert.deepEqual((await reopened.local.read()).usage, {})
  assert.deepEqual(records.get('account').payload.records, {})
})

test('same-slot sign-in invalidates stale model refresh, removal, resume and accounting', async () => {
  const { accounts, local, action, route, session, modelReads } = settingsFixture()
  await accounts.signIn(session)
  const first = await accounts.access()
  const ref = registrationRef(first)
  await accounts.signIn(session, { target: ref })
  const current = await accounts.access()
  assert.equal(current.registrationId, first.registrationId)
  assert.equal(current.clientId, first.clientId)
  assert.notEqual(current.connectionId, first.connectionId)
  const query = id => `models?refresh=1&registrationId=${ref.id}&connectionId=${id}`
  assert.equal((await route(query(ref.connectionId))).status, 409)
  assert.deepEqual(modelReads, [])
  assert.equal((await route(query(current.connectionId))).status, 200)
  assert.deepEqual(modelReads, [[current.connectionId, true]])
  assert.equal((await action('remove', ref)).status, 409)
  const isOld = () => accounts.isCurrentRegistration(ref.id, ref.connectionId)
  await local.record(ref.id, { inputTokens: 7 }, isOld)
  await local.limit(ref.id, isOld)
  assert.deepEqual((await local.read()).usage, {})
  await local.limit(ref.id)
  assert.equal((await action('resume', ref)).status, 409)
  assert.equal(local.usageView(await local.read(), ref.id).paused, true)
  assert.equal((await action('resume', registrationRef(current))).status, 200)
  assert.equal(local.usageView(await local.read(), ref.id).paused, false)
})

test('account nicknames distinguish registrations with the same email and follow the saved slot', async () => {
  const fixture = settingsFixture()
  const { accounts, action, status, session, records, revocations } = fixture
  records.set('settings', { kind: 'grant', payload: { version: 1, settings: { automaticTitles: true } } })
  await accounts.signIn(session)
  const first = registrationRef(await accounts.access())
  await accounts.signIn(session, { addAccount: true })
  const second = registrationRef(await accounts.access())
  const initial = await status()
  assert.equal(initial.registrations[0].email, initial.registrations[1].email)
  assert.equal(initial.registrations.every(account => !Object.hasOwn(account, 'nickname')), true)
  const vault = records.get('account')
  assert.equal((await action('rename', { ...first, nickname: '  工作区一  ' })).status, 200)
  const result = await action('rename', { ...second, nickname: '工作区二' })
  assert.equal(result.status, 200)
  assert.equal((await result.json()).active, second.id)
  assert.equal(records.get('account'), vault)
  assert.equal(fixture.announcements(), 2)

  assert.equal((await action('select', { id: first.id })).status, 200)
  const selected = registrationRef(await accounts.access())
  await accounts.signIn(session, { target: selected })
  const signedIn = registrationRef(await accounts.access())
  assert.equal(signedIn.id, first.id)
  assert.notEqual(signedIn.connectionId, selected.connectionId)
  const stale = await action('rename', { ...selected, nickname: 'Stale' })
  assert.equal(stale.status, 409)
  assert.deepEqual(await stale.json(), { error: 'ACCOUNT_CHANGED' })

  await accounts.signOut(session, registrationRef(await accounts.access()))
  const reopened = fixture.reopen()
  const view = await reopened.status()
  assert.equal(view.settings.automaticTitles, true)
  assert.deepEqual(view.registrations.map(({ id, state, nickname }) => [id, state, nickname]), [
    [first.id, 'disconnected', '工作区一'], [second.id, 'connected', '工作区二'],
  ])
  const remove = await reopened.action('remove', second)
  assert.equal(remove.status, 200)
  assert.deepEqual((await reopened.local.read()).nicknames, { [first.id]: '工作区一' })
  const late = await reopened.action('rename', { ...second, nickname: 'Late' })
  assert.equal(late.status, 409)
  assert.deepEqual(await late.json(), { error: 'ACCOUNT_CHANGED' })
  assert.deepEqual(revocations.map(([id]) => id), ['registration-1', 'registration-2'])

  const { id, connectionId } = view.registrations[0]
  const cleared = await reopened.action('rename', { id, connectionId, nickname: '　 ' })
  assert.equal(cleared.status, 200)
  assert.equal(Object.hasOwn((await cleared.json()).registrations[0], 'nickname'), false)
  assert.deepEqual((await reopened.local.read()).nicknames, {})
})

test('account nickname validation limits input and failed writes can be retried', async () => {
  const fixture = settingsFixture()
  const { accounts, action, status, session } = fixture
  await accounts.signIn(session)
  const ref = registrationRef(await accounts.access())
  for (const nickname of [null, {}, 12, '😀'.repeat(24) + 'x', 'start\n', '\tend', 'a\x00b',
    'a\u0085b', 'a\u2028b', 'a\u2029b', 'a\u061cb', 'a\u202eb', 'a\u2067b']) {
    const response = await action('rename', { ...ref, nickname })
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error: 'INVALID_NICKNAME' })
  }
  for (const patch of [{ connectionId: 'invalid' }, { id: null }, { extra: true }, { nickname: undefined }]) {
    assert.equal((await action('rename', { ...ref, nickname: 'Valid', ...patch })).status, 400)
  }
  const nickname = '😀'.repeat(24)
  fixture.failSettingsWrite()
  const failure = await action('rename', { ...ref, nickname })
  assert.equal(failure.status, 503)
  assert.deepEqual(await failure.json(), { error: 'SETTINGS_UNAVAILABLE' })
  const afterFailure = await status()
  assert.equal(afterFailure.pending, null)
  assert.equal(Object.hasOwn(afterFailure.registrations[0], 'nickname'), false)
  const retry = await action('rename', { ...ref, nickname })
  assert.equal(retry.status, 200)
  assert.equal((await retry.json()).registrations[0].nickname, nickname)
})

test('welcome acknowledgment preserves the previous choice and enabling titles takes consent', async () => {
  const { action, status } = settingsFixture()
  assert.equal((await status()).settings.automaticTitles, false)
  const proceed = await (await action('welcome')).json()
  assert.equal(proceed.welcomeSeen, true)
  assert.equal(proceed.settings.automaticTitles, false)
  assert.equal((await action('welcome', { enableAutomaticTitles: 'true' })).status, 400)
  assert.equal((await (await action('welcome', { enableAutomaticTitles: true })).json()).settings.automaticTitles, true)
  assert.equal((await (await action('welcome')).json()).settings.automaticTitles, true)
  await action('configure', { settings: { automaticTitles: false } })
  assert.equal((await (await action('welcome')).json()).settings.automaticTitles, false)
})
