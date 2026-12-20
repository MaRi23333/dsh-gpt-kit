import assert from 'node:assert/strict'
import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { Accounts } from '../src/accounts.js'
import { CatalogStore } from '../src/catalog-store.js'
import { isCatalogUnauthorized, isExpiredAccess, issuer, SiwcError } from '../src/http.js'
import { LocalSettings } from '../src/local-settings.js'
import { ModelCatalog, normalizeCatalogEntries, projectModels, sanitizeCatalogEntries } from '../src/models.js'
import { planScope } from '../src/oauth.js'
import { registerSettingsApi } from '../src/settings-api.js'

const scopes = [planScope, 'resource.invoke']
const fakeProtection = { seal: async data => Buffer.from(data), open: async data => Buffer.from(data) }
const flush = () => new Promise(resolve => setImmediate(resolve))
const session = { signal: new AbortController().signal, notify() {} }

function credentialsFixture() {
  const records = new Map()
  const writes = []
  const nested = []
  const context = new AsyncLocalStorage()
  let tail = Promise.resolve()
  return {
    records, writes, nested,
    readRecord: async key => records.get(key),
    modifyRecord(key, update) {
      if (context.getStore()) {
        const error = new Error('Re-entrant modifyRecord call')
        nested.push(error)
        return Promise.reject(error)
      }
      const operation = tail.then(() => context.run(true, async () => {
        const next = await update(records.get(key))
        if (next !== undefined) {
          records.set(key, next)
          writes.push(key)
        }
        return records.get(key)
      }))
      tail = operation.catch(() => undefined)
      return operation
    },
  }
}

function sharedCredentialsFixture() {
  const disk = { records: new Map(), writes: [] }
  let tail = Promise.resolve()
  function connect(hooks = {}) {
    const snapshot = new Map()
    const nested = []
    const context = new AsyncLocalStorage()
    let calls = 0
    return {
      snapshot, nested,
      readRecord: async key => snapshot.get(key),
      modifyRecord(key, update) {
        if (context.getStore()) {
          const error = new Error('Re-entrant modifyRecord call')
          nested.push(error)
          return Promise.reject(error)
        }
        const operation = tail.then(() => context.run(true, async () => {
          snapshot.clear()
          for (const [name, value] of disk.records) snapshot.set(name, value)
          await hooks.beforeUpdate?.(key, ++calls)
          const next = await update(snapshot.get(key))
          if (next !== undefined) {
            snapshot.set(key, next)
            disk.records.set(key, next)
            disk.writes.push({ key, value: next })
          }
          return snapshot.get(key)
        }))
        tail = operation.catch(() => undefined)
        return operation
      },
    }
  }
  return { disk, connect }
}

function inventoryFetcher(url) {
  if (url === `${issuer}/.well-known/openid-configuration`) {
    return Response.json({ issuer, revocation_endpoint: `${issuer}/api/accounts/oauth/revoke` })
  }
  return new Response(null, { status: 200 })
}

function accountsForCredentials(credentials) {
  return new Accounts({
    credentials, key: 'account', installationKey: 'installation', protection: fakeProtection,
    login: async () => ({
      clientId: 'synthetic-client', subject: 'synthetic-user', idToken: 'synthetic-id',
      tokens: { access: 'synthetic-access', refresh: 'synthetic-refresh', scopes, expiresAt: Date.now() + 600_000 },
    }),
    fetcher: async url => inventoryFetcher(url),
  })
}

function sharedHost(shared, hooks) {
  const credentials = shared.connect(hooks)
  const accounts = accountsForCredentials(credentials)
  const catalogStore = new CatalogStore(credentials, 'catalog',
    (registrationId, connectionId) => accounts.isCurrentActiveConnection(registrationId, connectionId))
  return { credentials, accounts, catalogStore }
}

function blockLock(credentials) {
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const held = credentials.modifyRecord('test-lock', async () => {
    entered.resolve()
    await release.promise
    return undefined
  })
  return { entered: entered.promise, release: () => release.resolve(), held }
}

async function signIn(accounts) {
  await accounts.signIn(session)
  const view = await accounts.view()
  return view.registrations.find(account => account.id === view.active)
}

function accountsFixture(options = {}) {
  const credentials = options.credentials ?? credentialsFixture()
  const catalogStore = new CatalogStore(credentials, 'catalog')
  const accounts = new Accounts({
    credentials, key: 'account', installationKey: 'installation', protection: fakeProtection,
    login: async () => ({
      clientId: 'synthetic-client', subject: 'synthetic-user', idToken: 'synthetic-id',
      tokens: { access: 'synthetic-access', refresh: 'synthetic-refresh', scopes, expiresAt: Date.now() + 600_000 },
    }),
    fetcher: async url => {
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return Response.json({ issuer, revocation_endpoint: `${issuer}/api/accounts/oauth/revoke` })
      }
      return new Response(null, { status: 200 })
    },
    ...options.accounts,
  })
  return { credentials, catalogStore, accounts, session }
}

function guardedAccountsFixture() {
  const credentials = credentialsFixture()
  const accounts = new Accounts({
    credentials, key: 'account', installationKey: 'installation', protection: fakeProtection,
    login: async () => ({
      clientId: 'synthetic-client', subject: 'synthetic-user', idToken: 'synthetic-id',
      tokens: { access: 'synthetic-access', refresh: 'synthetic-refresh', scopes, expiresAt: Date.now() + 600_000 },
    }),
    fetcher: async url => {
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return Response.json({ issuer, revocation_endpoint: `${issuer}/api/accounts/oauth/revoke` })
      }
      return new Response(null, { status: 200 })
    },
  })
  const catalogStore = new CatalogStore(credentials, 'catalog',
    (registrationId, connectionId) => accounts.isCurrentActiveConnection(registrationId, connectionId))
  return { credentials, catalogStore, accounts }
}

test('catalog store persists only whitelisted capability fields on disk', async () => {
  const credentials = credentialsFixture()
  const local = new LocalSettings(credentials, 'settings')
  await local.configure({ automaticTitles: true })
  const before = structuredClone(credentials.records.get('settings'))
  const store = new CatalogStore(credentials, 'catalog')
  const entries = [
    {
      id: 'model-a', name: 'Model A', inputModalities: ['text', 'image', 'audio'], reasoningSummary: true,
      efforts: ['low', 'high', 'high', 'bogus'], defaultEffort: 'high', contextWindow: 128_000,
      tokens: { access: 'secret-access' }, cookies: 'secret-cookie', email: 'user@example.test',
      clientId: 'secret-client', subject: 'secret-subject', idToken: 'secret-id-token',
      headers: { authorization: 'Bearer secret' }, raw: { nested: 'secret' }, unknown: 'secret-unknown',
    },
    {
      id: 'model-b', name: 'Model B', inputModalities: ['image'], efforts: ['invalid'], defaultEffort: 'medium',
      contextWindow: -1, reasoningSummary: 'true',
    },
    { id: '', name: 'Invalid' },
    { id: 'invalid-name', name: '' },
    { id: 'model-a', name: 'Duplicate' },
    { id: 'model-c', name: 'Model C', efforts: ['low', 'low', 'max'], defaultEffort: 'max', contextWindow: 1.5 },
  ]

  await store.save('registration-1', 'connection-1', entries, 1_234)
  const record = credentials.records.get('catalog')
  assert.deepEqual(record, {
    kind: 'grant',
    payload: {
      version: 1,
      catalogs: {
        'registration-1': {
          connectionId: 'connection-1', updatedAt: 1_234,
          models: [
            { id: 'model-a', name: 'Model A', inputModalities: ['text', 'image'], reasoningSummary: true,
              efforts: ['low', 'high'], defaultEffort: 'high', contextWindow: 128_000 },
            { id: 'model-b', name: 'Model B', inputModalities: ['image'], defaultEffort: 'medium' },
            { id: 'model-c', name: 'Model C', efforts: ['low', 'max'], defaultEffort: 'max' },
          ],
        },
      },
    },
  })
  const serialized = JSON.stringify(record)
  for (const forbidden of ['secret', 'cookie', 'example.test', 'audio', 'bogus', 'tokens', 'clientId', 'subject', 'idToken', 'headers', 'unknown']) {
    assert.equal(serialized.includes(forbidden), false, forbidden)
  }
  assert.deepEqual(await store.read('registration-1', 'connection-1'), {
    updatedAt: 1_234,
    entries: record.payload.catalogs['registration-1'].models,
  })
  assert.equal(await store.read('registration-1', 'other-connection'), undefined)
  assert.equal(await store.read('other-registration', 'connection-1'), undefined)
  assert.deepEqual(credentials.records.get('settings'), before)
  assert.equal((await local.read()).settings.automaticTitles, true)
})

test('catalog store degrades on corrupt records and ignores invalid or stale snapshots', async () => {
  const credentials = credentialsFixture()
  const store = new CatalogStore(credentials, 'catalog')

  await store.save('registration-1', 'connection-1', [{ id: 'stale', name: 'Stale' }])
  await store.save('registration-1', 'connection-2', [{ id: 'fresh', name: 'Fresh' }])
  assert.equal(await store.read('registration-1', 'connection-1'), undefined)
  assert.deepEqual((await store.read('registration-1', 'connection-2')).entries.map(entry => entry.id), ['fresh'])
  await store.save('registration-2', 'connection-3', [{ id: 'other', name: 'Other' }])
  await store.remove('registration-1')
  assert.equal(await store.read('registration-1', 'connection-2'), undefined)
  assert.deepEqual((await store.read('registration-2', 'connection-3')).entries.map(entry => entry.id), ['other'])

  const writesBefore = credentials.writes.length
  await store.remove('missing-registration')
  await store.save('registration-3', 'connection-4', [])
  await store.save('', 'connection-4', [{ id: 'invalid', name: 'Invalid' }])
  await store.save('registration-3', '', [{ id: 'invalid', name: 'Invalid' }])
  await store.save('registration-3', 'connection-4', [{ id: '', name: 'Invalid' }])
  assert.equal(credentials.writes.length, writesBefore)

  const corrupt = [
    undefined,
    { kind: 'grant', payload: { version: 2, catalogs: { 'registration-x': { connectionId: 'connection-x', updatedAt: 1, models: [{ id: 'm', name: 'M' }] } } } },
    { kind: 'grant', payload: { version: 1, catalogs: [] } },
    { kind: 'other', payload: {} },
    { kind: 'grant', payload: { version: 1, catalogs: { 'registration-x': { connectionId: 'connection-x', updatedAt: 'now', models: [{ id: 'm', name: 'M' }] } } } },
    { kind: 'grant', payload: { version: 1, catalogs: { 'registration-x': { connectionId: 'connection-x', updatedAt: 1, models: [] } } } },
    { kind: 'grant', payload: { version: 1, catalogs: { 'registration-x': { connectionId: 'connection-x', updatedAt: 1, models: [{ id: '', name: 'Bad' }] } } } },
    { kind: 'grant', payload: { version: 1, catalogs: { 'registration-x': 'broken' } } },
  ]
  for (const record of corrupt) {
    credentials.records.set('catalog', record)
    assert.equal(await store.read('registration-x', 'connection-x'), undefined)
    const writes = credentials.writes.length
    await store.remove('registration-x')
    const malformedEntry = record?.payload?.version === 1 && Object.hasOwn(record.payload.catalogs ?? {}, 'registration-x')
    assert.equal(credentials.writes.length, writes + (malformedEntry ? 1 : 0))
  }

  credentials.records.set('catalog', { kind: 'grant', payload: { version: 99, catalogs: [] } })
  await store.save('registration-x', 'connection-x', [{ id: 'clean', name: 'Clean' }], 42)
  assert.deepEqual(await store.read('registration-x', 'connection-x'), {
    updatedAt: 42, entries: [{ id: 'clean', name: 'Clean' }],
  })

  const broken = {
    readRecord: async () => { throw new Error('disk unavailable') },
    modifyRecord: async () => { throw new Error('disk unavailable') },
  }
  const degraded = new CatalogStore(broken, 'catalog')
  assert.equal(await degraded.read('registration-x', 'connection-x'), undefined)
  await degraded.save('registration-x', 'connection-x', [{ id: 'm', name: 'M' }])
  await degraded.remove('registration-x')
})

test('catalog capability sanitizer keeps only valid raw modalities and effort fields', () => {
  const entries = sanitizeCatalogEntries([
    { id: 'm', name: 'M', inputModalities: ['image', 'text', 'image', 'audio'], efforts: ['invalid', 'low', 'low'], defaultEffort: 'bogus', contextWindow: 1 },
    { id: 'n', name: 'N', inputModalities: ['audio'], efforts: [], defaultEffort: 'none' },
  ])
  assert.deepEqual(entries, [
    { id: 'm', name: 'M', inputModalities: ['text', 'image'], efforts: ['low'], contextWindow: 1 },
    { id: 'n', name: 'N', inputModalities: [], defaultEffort: 'none' },
  ])
  assert.deepEqual(sanitizeCatalogEntries(undefined), [])
})

test('model catalog hydrates a persisted snapshot, deduplicates reads, and clears stale connections', async () => {
  const entries = normalizeCatalogEntries({ models: [
    { visibility: 'list', slug: 'persisted-model', display_name: 'Persisted', input_modalities: ['text', 'image'] },
  ] })
  assert.deepEqual(entries[0].inputModalities, ['text', 'image'])
  const store = {
    reads: 0, models: entries,
    async read(registrationId, connectionId) {
      this.reads++
      if (registrationId === 'registration-1' && connectionId === 'connection-1') return { updatedAt: 1, entries: this.models }
    },
    async save() {},
  }
  const gate = Promise.withResolvers()
  let fetches = 0
  const catalog = new ModelCatalog(async () => {
    fetches++
    return Response.json({ models: [{ visibility: 'list', slug: 'live-model' }] })
  }, () => true, store)
  const account = { registrationId: 'registration-1', connectionId: 'connection-1', tokens: { access: 'access' } }

  assert.equal(await catalog.hydrate(account), true)
  assert.equal(store.reads, 1)
  assert.equal(catalog.cached('connection-1').expiresAt, 0)
  assert.deepEqual([...catalog.cached('connection-1').models.keys()], ['persisted-model'])
  assert.equal(await catalog.hydrate(account), false)
  assert.equal(store.reads, 1)

  let loads = 0
  let announcements = 0
  const load = async (connection, signal) => {
    loads++
    await gate.promise
    await catalog.read(connection, signal, true)
  }
  const target = { registrationId: 'registration-1', connectionId: 'connection-1', tokens: { access: 'access' } }
  assert.deepEqual([...catalog.discover(target, load, () => announcements++).keys()], ['persisted-model'])
  await flush()
  assert.equal(loads, 1)
  assert.deepEqual([...catalog.discover(target, load, () => announcements++).keys()], ['persisted-model'])
  assert.equal(loads, 1)
  gate.resolve()
  for (let index = 0; index < 10 && announcements === 0; index++) await flush()
  assert.equal(announcements, 1)
  assert.equal(fetches, 1)
  assert.deepEqual([...catalog.cached('connection-1').models.keys()], ['live-model'])

  catalog.clearRegistration('other-registration')
  assert.ok(catalog.cached('connection-1'))
  catalog.clearRegistration('registration-1')
  assert.equal(catalog.cached('connection-1'), undefined)

  await catalog.reconcileDiscovery(async () => ({ connectionId: 'connection-1' }))
  assert.equal(await catalog.hydrate(account), true)
  await catalog.reconcileDiscovery(async () => ({ connectionId: 'changed-connection' }))
  assert.equal(catalog.cached('connection-1'), undefined)

  const pendingStore = Promise.withResolvers()
  let pendingReads = 0
  const concurrent = new ModelCatalog(async () => { throw new Error('Unexpected network request') }, () => true, {
    async read() { pendingReads++; return pendingStore.promise },
  })
  const first = concurrent.hydrate(account)
  const second = concurrent.hydrate(account)
  await flush()
  assert.equal(pendingReads, 1)
  pendingStore.resolve({ updatedAt: 1, entries })
  assert.deepEqual(await Promise.all([first, second]), [true, true])
  assert.ok(concurrent.cached('connection-1'))
  concurrent.close()

  const stopStore = { async read() { return { updatedAt: 1, entries } } }
  const stopping = new ModelCatalog(async () => new Response('{}'), () => true, stopStore)
  await stopping.hydrate(account)
  let aborted = false
  const waiting = stopping.discover(target, (_connection, signal) => {
    signal.addEventListener('abort', () => { aborted = true })
    return new Promise(() => {})
  }, () => {})
  assert.deepEqual([...waiting.keys()], ['persisted-model'])
  stopping.clearRegistration('registration-1')
  assert.equal(aborted, true)
  stopping.close()
})

test('toggling image capability reprojects cached models without another network request', async () => {
  let canReadImages = true
  let requests = 0
  const payload = { models: [
    { visibility: 'list', slug: 'vision', display_name: 'Vision', input_modalities: ['text', 'image', 'audio'],
      supports_reasoning_summary_parameter: true, supported_reasoning_levels: ['low', 'medium'], default_reasoning_level: 'medium',
      context_window: 200_000 },
    { visibility: 'list', slug: 'gpt-6.2-sol' },
  ] }
  const normalized = normalizeCatalogEntries(payload)
  assert.deepEqual(normalized[0].inputModalities, ['text', 'image'])
  assert.deepEqual(normalized[1].inputModalities, ['text', 'image'])
  const projected = projectModels(normalized, false)
  assert.equal(projected.get('vision').provider, 'chatgpt-plan')
  assert.deepEqual(projected.get('vision').inputModalities, ['text'])
  assert.deepEqual(projected.get('vision').reasoning.efforts.map(effort => effort.id), ['low', 'medium'])
  assert.equal(projected.get('vision').reasoningDefaultEffort, 'medium')
  assert.equal(projected.get('vision').reasoningSummary, true)
  assert.equal(projected.get('vision').context.contextWindow, 200_000)
  assert.deepEqual(projected.get('vision').badge, { text: { en: 'ChatGPT subscription', zh: 'ChatGPT 订阅' }, tone: 'info' })

  const catalog = new ModelCatalog(async () => {
    requests++
    return Response.json(payload)
  }, () => canReadImages)
  const account = { connectionId: 'vision-connection', tokens: { access: 'access' } }
  const initial = await catalog.read(account)
  const saved = catalog.cached(account.connectionId)
  assert.equal(requests, 1)
  assert.deepEqual(initial.get('vision').inputModalities, ['text', 'image'])

  canReadImages = false
  assert.deepEqual([...saved.models.get('vision').inputModalities], ['text'])
  const hidden = await catalog.read(account)
  assert.equal(requests, 1)
  assert.equal(catalog.cached(account.connectionId), saved)
  assert.deepEqual(hidden.get('vision').inputModalities, ['text'])
  assert.deepEqual(saved.models.get('vision').inputModalities, ['text'])

  canReadImages = true
  const shown = await catalog.read(account)
  assert.equal(requests, 1)
  assert.equal(catalog.cached(account.connectionId), saved)
  assert.deepEqual(shown.get('vision').inputModalities, ['text', 'image'])
  assert.deepEqual(saved.models.get('vision').inputModalities, ['text', 'image'])
})

test('sign out cleans the registration catalog without failing when cleanup throws', async () => {
  const credentials = credentialsFixture()
  const catalogStore = new CatalogStore(credentials, 'catalog')
  const disconnected = []
  const accounts = new Accounts({
    credentials, key: 'account', installationKey: 'installation', protection: fakeProtection,
    login: async () => ({
      clientId: 'synthetic-client', subject: 'synthetic-user', idToken: 'synthetic-id',
      tokens: { access: 'synthetic-access', refresh: 'synthetic-refresh', scopes, expiresAt: Date.now() + 600_000 },
    }),
    fetcher: async url => {
      if (url === `${issuer}/.well-known/openid-configuration`) {
        return Response.json({ issuer, revocation_endpoint: `${issuer}/api/accounts/oauth/revoke` })
      }
      return new Response(null, { status: 200 })
    },
    onDisconnect: async id => {
      disconnected.push(id)
      await catalogStore.remove(id)
    },
  })
  const registration = await signIn(accounts)
  await catalogStore.save(registration.id, registration.connectionId, [{ id: 'model', name: 'Model' }])
  await accounts.signOut(session, { id: registration.id, connectionId: registration.connectionId })
  assert.deepEqual(disconnected, [registration.id])
  assert.equal(await catalogStore.read(registration.id, registration.connectionId), undefined)

  const failing = accountsFixture({ accounts: { onDisconnect: async () => { throw new Error('catalog unavailable') } } })
  const other = await signIn(failing.accounts)
  const notices = []
  const signOutSession = { signal: new AbortController().signal, notify: notice => notices.push(notice.code) }
  await failing.accounts.signOut(signOutSession, { id: other.id, connectionId: other.connectionId })
  assert.ok(notices.includes('DISCONNECTED'))
})

test('account removal clears local settings and the persisted catalog only for a current connection', async () => {
  const fixture = accountsFixture()
  const { credentials, catalogStore, accounts } = fixture
  const local = new LocalSettings(credentials, 'settings')
  const routes = new Map()
  const cleared = []
  registerSettingsApi({ connection: { fetch: { register: route => routes.set(route.path, route.fetch) } }, on() {} }, {
    accounts, local,
    readCatalog: async () => new Map(),
    announceModelsChanged() {},
    checkNetwork: async () => {},
    clearRegistration: async id => {
      cleared.push(id)
      await catalogStore.remove(id)
    },
  })
  const registration = await signIn(accounts)
  await catalogStore.save(registration.id, registration.connectionId, [{ id: 'model', name: 'Model' }])
  const url = new URL('http://localhost/api/dsh-gpt-kit/action')
  const remove = body => routes.get(url.pathname)(new Request(url, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-gpt-kit': 'settings' }, body: JSON.stringify(body),
  }))

  const stale = await remove({ action: 'remove', id: registration.id, connectionId: '00000000-0000-0000-0000-000000000000' })
  assert.equal(stale.status, 409)
  assert.deepEqual(cleared, [])
  assert.ok(await catalogStore.read(registration.id, registration.connectionId))

  const removed = await remove({ action: 'remove', id: registration.id, connectionId: registration.connectionId })
  assert.equal(removed.status, 200)
  assert.equal((await removed.json()).outcome, 'REMOVED')
  assert.deepEqual(cleared, [registration.id])
  assert.equal(await catalogStore.read(registration.id, registration.connectionId), undefined)
})

test('catalog unauthorized classification leaves stream token errors unchanged', () => {
  const diagnostic = new SiwcError('HTTP_401', 'Diagnostic detail', { status: 401 })
  const unauthorized = new SiwcError('unauthorized', 'Unauthorized', { status: 401 })
  const invalid = new SiwcError('invalid_token', 'Invalid token', { status: 401 })
  const expired = new SiwcError('token_expired', 'Token expired', { status: 401 })
  assert.equal(isExpiredAccess(diagnostic), false)
  assert.equal(isExpiredAccess(unauthorized), false)
  assert.equal(isCatalogUnauthorized(diagnostic), true)
  assert.equal(isCatalogUnauthorized(unauthorized), true)
  assert.equal(isCatalogUnauthorized(invalid), true)
  assert.equal(isCatalogUnauthorized(expired), true)
  assert.equal(isCatalogUnauthorized(new SiwcError('forbidden', 'Forbidden', { status: 401 })), false)
  assert.equal(isCatalogUnauthorized(new SiwcError('unauthorized', 'Bad request', { status: 400 })), false)
})

test('catalog store rejects prototype pollution keys without writing', async () => {
  const credentials = credentialsFixture()
  const store = new CatalogStore(credentials, 'catalog')
  credentials.records.set('catalog', JSON.parse(
    '{"kind":"grant","payload":{"version":1,"catalogs":{"__proto__":{"connectionId":"connection","updatedAt":1,"models":[{"id":"poison","name":"Poison"}]}}}}',
  ))
  for (const key of ['__proto__', 'constructor', 'prototype']) {
    const writes = credentials.writes.length
    assert.equal(await store.read(key, 'connection'), undefined)
    await store.save(key, 'connection', [{ id: 'model', name: 'Model' }])
    await store.remove(key)
    assert.equal(credentials.writes.length, writes)
  }
  assert.equal(Object.hasOwn(Object.prototype, 'poison'), false)
  assert.equal(({}).poison, undefined)
})

test('catalog store canSave guard prevents catalog writes when rejected', async () => {
  const credentials = credentialsFixture()
  const calls = []
  const store = new CatalogStore(credentials, 'catalog', async (registrationId, connectionId) => {
    calls.push([registrationId, connectionId])
    return false
  })
  await store.save('registration-1', 'connection-1', [{ id: 'model', name: 'Model' }])
  assert.deepEqual(calls, [['registration-1', 'connection-1']])
  assert.equal(credentials.writes.length, 0)
  assert.equal(credentials.records.has('catalog'), false)
})

test('late catalog saves cannot resurrect signed-out or removed registrations', async () => {
  const signedOut = guardedAccountsFixture()
  const first = await signIn(signedOut.accounts)
  await signedOut.catalogStore.save(first.id, first.connectionId, [{ id: 'before', name: 'Before' }])
  await signedOut.accounts.signOut(session, { id: first.id, connectionId: first.connectionId })
  await signedOut.catalogStore.remove(first.id)
  await signedOut.catalogStore.save(first.id, first.connectionId, [{ id: 'late', name: 'Late' }])
  assert.equal(await signedOut.catalogStore.read(first.id, first.connectionId), undefined)
  assert.equal(Object.hasOwn(signedOut.credentials.records.get('catalog')?.payload?.catalogs ?? {}, first.id), false)

  const removed = guardedAccountsFixture()
  const second = await signIn(removed.accounts)
  await removed.accounts.remove(second.id, second.connectionId, async () => {}, new AbortController().signal)
  await removed.catalogStore.save(second.id, second.connectionId, [{ id: 'late', name: 'Late' }])
  assert.equal(await removed.catalogStore.read(second.id, second.connectionId), undefined)
  assert.equal(Object.hasOwn(removed.credentials.records.get('catalog')?.payload?.catalogs ?? {}, second.id), false)
})

test('late model catalog reads cannot resurrect or overwrite disk snapshots', async () => {
  const signedOut = guardedAccountsFixture()
  const first = await signIn(signedOut.accounts)
  const firstAccount = await signedOut.accounts.catalogAccount()
  const firstFetch = Promise.withResolvers()
  const signedOutCatalog = new ModelCatalog(async () => firstFetch.promise, () => false, signedOut.catalogStore)
  const staleRead = signedOutCatalog.read(firstAccount, undefined, true)
  await signedOut.accounts.signOut(session, { id: first.id, connectionId: first.connectionId })
  await signedOut.catalogStore.remove(first.id)
  firstFetch.resolve(Response.json({ models: [{ visibility: 'list', slug: 'late-model' }] }))
  await staleRead
  assert.equal(await signedOut.catalogStore.read(first.id, first.connectionId), undefined)
  signedOutCatalog.close()

  const rotated = guardedAccountsFixture()
  const registration = await signIn(rotated.accounts)
  const oldAccount = await rotated.accounts.catalogAccount()
  const oldFetch = Promise.withResolvers()
  const rotatedCatalog = new ModelCatalog(async () => oldFetch.promise, () => false, rotated.catalogStore)
  const oldRead = rotatedCatalog.read(oldAccount, undefined, true)
  await rotated.accounts.signIn(session, { target: { id: registration.id, connectionId: registration.connectionId } })
  const view = await rotated.accounts.view()
  const current = view.registrations.find(account => account.id === registration.id)
  assert.notEqual(current.connectionId, registration.connectionId)
  await rotated.catalogStore.save(registration.id, current.connectionId, [{ id: 'newer', name: 'Newer' }])
  oldFetch.resolve(Response.json({ models: [{ visibility: 'list', slug: 'stale-model' }] }))
  await oldRead
  const persisted = await rotated.catalogStore.read(registration.id, current.connectionId)
  assert.deepEqual(persisted.entries.map(entry => entry.id), ['newer'])
  assert.equal(await rotated.catalogStore.read(registration.id, registration.connectionId), undefined)
  rotatedCatalog.close()
})

test('late saves reject a rotated connection and accept the active connection', async () => {
  const fixture = guardedAccountsFixture()
  const first = await signIn(fixture.accounts)
  await fixture.catalogStore.save(first.id, first.connectionId, [{ id: 'old', name: 'Old' }])
  await fixture.accounts.signIn(session, { target: { id: first.id, connectionId: first.connectionId } })
  const view = await fixture.accounts.view()
  const current = view.registrations.find(account => account.id === first.id)
  await fixture.catalogStore.save(first.id, current.connectionId, [{ id: 'new', name: 'New' }])
  await fixture.catalogStore.save(first.id, first.connectionId, [{ id: 'stale', name: 'Stale' }])
  assert.deepEqual((await fixture.catalogStore.read(first.id, current.connectionId)).entries.map(entry => entry.id), ['new'])
  assert.equal(await fixture.catalogStore.read(first.id, first.connectionId), undefined)
  assert.equal(await fixture.accounts.isCurrentActiveConnection(first.id, first.connectionId), false)
  assert.equal(await fixture.accounts.isCurrentActiveConnection(first.id, current.connectionId), true)
})

test('a live catalog read racing with hydration commits and persists the fresh catalog', async () => {
  const snapshotGate = Promise.withResolvers()
  const fetchGate = Promise.withResolvers()
  const saves = []
  let fetches = 0
  const store = {
    async read() { return snapshotGate.promise },
    async save(registrationId, connectionId, entries) { saves.push({ registrationId, connectionId, entries }) },
  }
  const catalog = new ModelCatalog(async () => {
    fetches++
    return fetchGate.promise
  }, () => true, store)
  const account = { registrationId: 'registration-race', connectionId: 'connection-race', tokens: { access: 'access' } }
  const reading = catalog.read(account, undefined, true)
  const hydrating = catalog.hydrate(account)
  snapshotGate.resolve({
    updatedAt: 1, entries: normalizeCatalogEntries({ models: [{ visibility: 'list', slug: 'hydrated-model' }] }),
  })
  assert.equal(await hydrating, true)
  const hydrated = catalog.cached(account.connectionId)
  assert.equal(hydrated.hydrated, true)
  assert.equal(hydrated.expiresAt, 0)
  assert.deepEqual([...hydrated.models.keys()], ['hydrated-model'])

  fetchGate.resolve(Response.json({ models: [{ visibility: 'list', slug: 'live-model' }] }))
  const live = await reading
  assert.deepEqual([...live.keys()], ['live-model'])
  const committed = catalog.cached(account.connectionId)
  assert.equal(committed.hydrated, false)
  assert.ok(committed.expiresAt > Date.now())
  assert.deepEqual([...committed.models.keys()], ['live-model'])
  assert.equal(saves.length, 1)
  assert.deepEqual(saves[0].entries.map(entry => entry.id), ['live-model'])
  assert.deepEqual([...(await catalog.read(account)).keys()], ['live-model'])
  assert.equal(fetches, 1)
  assert.equal(saves.length, 1)
  catalog.close()
})

test('clearRegistration invalidates an in-flight hydration', async () => {
  const gate = Promise.withResolvers()
  const catalog = new ModelCatalog(async () => {
    throw new Error('Unexpected network request')
  }, () => false, {
    async read() { return gate.promise },
    async save() {},
  })
  const account = { registrationId: 'registration-clear', connectionId: 'connection-clear', tokens: { access: 'access' } }
  const hydrating = catalog.hydrate(account)
  catalog.clearRegistration('registration-clear')
  gate.resolve({ updatedAt: 1, entries: normalizeCatalogEntries({ models: [{ visibility: 'list', slug: 'stale' }] }) })
  assert.equal(await hydrating, false)
  assert.equal(catalog.cached(account.connectionId), undefined)
  catalog.close()
})

test('reconcileDiscovery invalidates pending hydration only for a changed connection', async () => {
  const entries = normalizeCatalogEntries({ models: [{ visibility: 'list', slug: 'persisted' }] })
  const account = { registrationId: 'registration-reconcile', connectionId: 'connection-a', tokens: { access: 'access' } }

  const changedGate = Promise.withResolvers()
  const changed = new ModelCatalog(async () => {
    throw new Error('Unexpected network request')
  }, () => false, {
    async read() { return changedGate.promise },
    async save() {},
  })
  const changing = changed.hydrate(account)
  await changed.reconcileDiscovery(async () => ({ connectionId: 'connection-b' }))
  changedGate.resolve({ updatedAt: 1, entries })
  assert.equal(await changing, false)
  assert.equal(changed.cached('connection-a'), undefined)
  changed.close()

  const sameGate = Promise.withResolvers()
  const same = new ModelCatalog(async () => {
    throw new Error('Unexpected network request')
  }, () => false, {
    async read() { return sameGate.promise },
    async save() {},
  })
  const remaining = same.hydrate(account)
  await same.reconcileDiscovery(async () => ({ connectionId: 'connection-a' }))
  sameGate.resolve({ updatedAt: 1, entries })
  assert.equal(await remaining, true)
  assert.ok(same.cached('connection-a'))
  same.close()
})

test('queued catalog saves reconcile shared disk state and reject signed-out, removed, or rotated accounts', async () => {
  const signedOutShared = sharedCredentialsFixture()
  const signedOutActive = sharedHost(signedOutShared)
  const signedOutGate = Promise.withResolvers()
  const signedOutEntered = Promise.withResolvers()
  let signedOutArmed = false
  const signedOutOther = sharedHost(signedOutShared, {
    beforeUpdate: async key => {
      if (!signedOutArmed || key !== 'account') return
      signedOutArmed = false
      signedOutEntered.resolve()
      await signedOutGate.promise
    },
  })
  const signedOutRegistration = await signIn(signedOutActive.accounts)
  await signedOutActive.catalogStore.save(
    signedOutRegistration.id, signedOutRegistration.connectionId, [{ id: 'before', name: 'Before' }], 10)
  signedOutArmed = true
  const signingOut = signedOutOther.accounts.signOut(session, {
    id: signedOutRegistration.id, connectionId: signedOutRegistration.connectionId,
  })
  await signedOutEntered.promise
  const lateAfterSignOut = signedOutActive.catalogStore.save(
    signedOutRegistration.id, signedOutRegistration.connectionId, [{ id: 'late', name: 'Late' }], 99)
  signedOutGate.resolve()
  await Promise.all([signingOut, lateAfterSignOut])
  assert.equal(signedOutShared.disk.writes.filter(write => write.key === 'catalog').length, 1)
  assert.deepEqual((await signedOutActive.catalogStore.read(
    signedOutRegistration.id, signedOutRegistration.connectionId)).entries.map(entry => entry.id), ['before'])
  assert.deepEqual(signedOutActive.credentials.nested, [])
  assert.deepEqual(signedOutOther.credentials.nested, [])

  const removedShared = sharedCredentialsFixture()
  const removedActive = sharedHost(removedShared)
  const removedGate = Promise.withResolvers()
  const removedEntered = Promise.withResolvers()
  let removedArmed = false
  const removedOther = sharedHost(removedShared, {
    beforeUpdate: async key => {
      if (!removedArmed || key !== 'account') return
      removedArmed = false
      removedEntered.resolve()
      await removedGate.promise
    },
  })
  const removedRegistration = await signIn(removedActive.accounts)
  await removedActive.catalogStore.save(
    removedRegistration.id, removedRegistration.connectionId, [{ id: 'before', name: 'Before' }], 10)
  await removedOther.credentials.modifyRecord('account', async () => undefined)
  removedArmed = true
  const removing = removedOther.accounts.remove(
    removedRegistration.id, removedRegistration.connectionId, async () => {}, new AbortController().signal)
  await removedEntered.promise
  const lateAfterRemove = removedActive.catalogStore.save(
    removedRegistration.id, removedRegistration.connectionId, [{ id: 'late', name: 'Late' }], 99)
  removedGate.resolve()
  await Promise.all([removing, lateAfterRemove])
  assert.equal(removedShared.disk.writes.filter(write => write.key === 'catalog').length, 1)
  assert.deepEqual((await removedActive.catalogStore.read(
    removedRegistration.id, removedRegistration.connectionId)).entries.map(entry => entry.id), ['before'])
  assert.deepEqual(removedActive.credentials.nested, [])
  assert.deepEqual(removedOther.credentials.nested, [])

  const rotatedShared = sharedCredentialsFixture()
  const rotatedActive = sharedHost(rotatedShared)
  const rotatedOther = sharedHost(rotatedShared)
  const rotatedRegistration = await signIn(rotatedActive.accounts)
  await rotatedActive.catalogStore.save(
    rotatedRegistration.id, rotatedRegistration.connectionId, [{ id: 'old', name: 'Old' }], 10)
  await rotatedOther.accounts.signIn(session, {
    target: { id: rotatedRegistration.id, connectionId: rotatedRegistration.connectionId },
  })
  const rotatedView = await rotatedOther.accounts.view()
  const rotatedCurrent = rotatedView.registrations.find(account => account.id === rotatedRegistration.id)
  assert.notEqual(rotatedCurrent.connectionId, rotatedRegistration.connectionId)
  const blocker = blockLock(rotatedOther.credentials)
  await blocker.entered
  const freshSave = rotatedOther.catalogStore.save(
    rotatedRegistration.id, rotatedCurrent.connectionId, [{ id: 'new', name: 'New' }], 20)
  const lateSave = rotatedActive.catalogStore.save(
    rotatedRegistration.id, rotatedRegistration.connectionId, [{ id: 'stale', name: 'Stale' }], 30)
  blocker.release()
  await Promise.all([blocker.held, freshSave, lateSave])
  assert.deepEqual((await rotatedActive.catalogStore.read(
    rotatedRegistration.id, rotatedCurrent.connectionId)).entries.map(entry => entry.id), ['new'])
  assert.equal(await rotatedActive.catalogStore.read(
    rotatedRegistration.id, rotatedRegistration.connectionId), undefined)
  assert.equal(rotatedShared.disk.writes.filter(write => write.key === 'catalog').length, 2)
  assert.deepEqual(rotatedActive.credentials.nested, [])
  assert.deepEqual(rotatedOther.credentials.nested, [])
})

test('in-transaction catalog saves serialize with sign-out, removal, and reconnect without nesting', async () => {
  const signedOut = guardedAccountsFixture()
  const signedOutRegistration = await signIn(signedOut.accounts)
  const signedOutGate = Promise.withResolvers()
  const signedOutEntered = Promise.withResolvers()
  let signedOutPause = true
  const signedOutStore = new CatalogStore(signedOut.credentials, 'catalog', async (registrationId, connectionId) => {
    const allowed = await signedOut.accounts.isCurrentActiveConnection(registrationId, connectionId)
    if (signedOutPause) {
      signedOutPause = false
      signedOutEntered.resolve()
      await signedOutGate.promise
    }
    return allowed
  })
  signedOut.accounts.onDisconnect = async id => { await signedOutStore.remove(id) }
  const signedOutWrites = signedOut.credentials.writes.length
  const signedOutSaving = signedOutStore.save(
    signedOutRegistration.id, signedOutRegistration.connectionId, [{ id: 'late', name: 'Late' }], 40)
  await signedOutEntered.promise
  const signingOut = signedOut.accounts.signOut(session, {
    id: signedOutRegistration.id, connectionId: signedOutRegistration.connectionId,
  })
  await flush()
  signedOutGate.resolve()
  await Promise.all([signedOutSaving, signingOut])
  assert.deepEqual(signedOut.credentials.writes.slice(signedOutWrites), ['catalog', 'account', 'catalog', 'account'])
  assert.equal(Object.hasOwn(
    signedOut.credentials.records.get('catalog')?.payload?.catalogs ?? {}, signedOutRegistration.id), false)
  assert.deepEqual(signedOut.credentials.nested, [])

  const removed = guardedAccountsFixture()
  const removedRegistration = await signIn(removed.accounts)
  const removedGate = Promise.withResolvers()
  const removedEntered = Promise.withResolvers()
  let removedPause = true
  const removedStore = new CatalogStore(removed.credentials, 'catalog', async (registrationId, connectionId) => {
    const allowed = await removed.accounts.isCurrentActiveConnection(registrationId, connectionId)
    if (removedPause) {
      removedPause = false
      removedEntered.resolve()
      await removedGate.promise
    }
    return allowed
  })
  const removedWrites = removed.credentials.writes.length
  const removedSaving = removedStore.save(
    removedRegistration.id, removedRegistration.connectionId, [{ id: 'late', name: 'Late' }], 50)
  await removedEntered.promise
  const removing = removed.accounts.remove(removedRegistration.id, removedRegistration.connectionId, async id => {
    await removedStore.remove(id)
  }, new AbortController().signal)
  await flush()
  removedGate.resolve()
  await Promise.all([removedSaving, removing])
  assert.deepEqual(removed.credentials.writes.slice(removedWrites), ['catalog', 'account', 'catalog', 'account'])
  assert.equal(Object.hasOwn(
    removed.credentials.records.get('catalog')?.payload?.catalogs ?? {}, removedRegistration.id), false)
  assert.deepEqual(removed.credentials.nested, [])

  const rotated = guardedAccountsFixture()
  const rotatedRegistration = await signIn(rotated.accounts)
  const rotatedGate = Promise.withResolvers()
  const rotatedEntered = Promise.withResolvers()
  let rotatedPause = true
  const rotatedStore = new CatalogStore(rotated.credentials, 'catalog', async (registrationId, connectionId) => {
    const allowed = await rotated.accounts.isCurrentActiveConnection(registrationId, connectionId)
    if (rotatedPause) {
      rotatedPause = false
      rotatedEntered.resolve()
      await rotatedGate.promise
    }
    return allowed
  })
  const rotatedSaving = rotatedStore.save(
    rotatedRegistration.id, rotatedRegistration.connectionId, [{ id: 'old', name: 'Old' }], 60)
  await rotatedEntered.promise
  const reconnecting = rotated.accounts.signIn(session, {
    target: { id: rotatedRegistration.id, connectionId: rotatedRegistration.connectionId },
  })
  await flush()
  rotatedGate.resolve()
  await Promise.all([rotatedSaving, reconnecting])
  const rotatedView = await rotated.accounts.view()
  const rotatedCurrent = rotatedView.registrations.find(account => account.id === rotatedRegistration.id)
  assert.notEqual(rotatedCurrent.connectionId, rotatedRegistration.connectionId)
  await rotatedStore.save(rotatedRegistration.id, rotatedCurrent.connectionId, [{ id: 'new', name: 'New' }], 70)
  assert.deepEqual((await rotatedStore.read(
    rotatedRegistration.id, rotatedCurrent.connectionId)).entries.map(entry => entry.id), ['new'])
  assert.equal(await rotatedStore.read(rotatedRegistration.id, rotatedRegistration.connectionId), undefined)
  assert.deepEqual(rotated.credentials.nested, [])
})

test('valid empty model catalogs clear stale disk snapshots without letting malformed or failed reads wipe them', async () => {
  for (const payload of [
    { models: [] },
    { models: [{ visibility: 'hidden', slug: 'hidden-model' }] },
  ]) {
    const fixture = guardedAccountsFixture()
    const registration = await signIn(fixture.accounts)
    const account = await fixture.accounts.catalogAccount()
    await fixture.catalogStore.save(registration.id, registration.connectionId, [{ id: 'stale', name: 'Stale' }], 1)
    const catalog = new ModelCatalog(async () => Response.json(payload), () => false, fixture.catalogStore)
    const models = await catalog.read(account, undefined, true)
    assert.equal(models.size, 0)
    assert.equal(await fixture.catalogStore.read(registration.id, registration.connectionId), undefined)
    const record = fixture.credentials.records.get('catalog')
    assert.equal(Object.hasOwn(record.payload.catalogs, registration.id), false)
    const cold = new ModelCatalog(async () => {
      throw new Error('Unexpected network request')
    }, () => false, fixture.catalogStore)
    assert.equal(await cold.hydrate(account), false)
    assert.equal(cold.cached(registration.connectionId), undefined)
    catalog.close()
    cold.close()
    assert.deepEqual(fixture.credentials.nested, [])
  }

  const preserved = guardedAccountsFixture()
  const preservedRegistration = await signIn(preserved.accounts)
  const preservedAccount = await preserved.accounts.catalogAccount()
  await preserved.catalogStore.save(
    preservedRegistration.id, preservedRegistration.connectionId, [{ id: 'valid', name: 'Valid' }], 2)
  const writesBefore = preserved.credentials.writes.length
  await preserved.catalogStore.save(preservedRegistration.id, preservedRegistration.connectionId, [{ bad: true }], 3)
  await preserved.catalogStore.save(preservedRegistration.id, preservedRegistration.connectionId, undefined, 4)
  assert.equal(preserved.credentials.writes.length, writesBefore)
  const failing = new ModelCatalog(async () => new Response(
    JSON.stringify({ error: { code: 'temporarily_unavailable' } }),
    { status: 503, headers: { 'content-type': 'application/json' } },
  ), () => false, preserved.catalogStore)
  await assert.rejects(() => failing.read(preservedAccount, undefined, true), error => error.status === 503)
  const invalid = new ModelCatalog(async () => Response.json({ models: 'broken' }), () => false, preserved.catalogStore)
  await assert.rejects(() => invalid.read(preservedAccount, undefined, true), error => error.code === 'INVALID_MODEL_CATALOG')
  for (const payload of [
    { models: [{ visibility: 'list', slug: null }] },
    { models: [{}] },
    { models: [{ visibility: 'hidden', slug: 'hidden-model' }, {}] },
    { models: [{ visibility: 'hidden', slug: '' }] },
    { models: [{ visibility: ' ', slug: 'invalid-visibility' }] },
  ]) {
    const malformed = new ModelCatalog(async () => Response.json(payload), () => false, preserved.catalogStore)
    assert.equal((await malformed.read(preservedAccount, undefined, true)).size, 0)
    assert.equal(preserved.credentials.writes.length, writesBefore)
    assert.deepEqual((await preserved.catalogStore.read(
      preservedRegistration.id, preservedRegistration.connectionId)).entries.map(entry => entry.id), ['valid'])
    malformed.close()
  }
  assert.equal(preserved.credentials.writes.length, writesBefore)
  assert.deepEqual((await preserved.catalogStore.read(
    preservedRegistration.id, preservedRegistration.connectionId)).entries.map(entry => entry.id), ['valid'])
  failing.close()
  invalid.close()
  const mixed = new ModelCatalog(async () => Response.json({ models: [
    { visibility: 'list', slug: 'replacement' },
    { visibility: 'list', slug: null },
    {},
  ] }), () => false, preserved.catalogStore)
  const replacement = await mixed.read(preservedAccount, undefined, true)
  assert.deepEqual([...replacement.keys()], ['replacement'])
  assert.deepEqual((await preserved.catalogStore.read(
    preservedRegistration.id, preservedRegistration.connectionId)).entries.map(entry => entry.id), ['replacement'])
  mixed.close()
  assert.deepEqual(preserved.credentials.nested, [])

  const rotated = guardedAccountsFixture()
  const rotatedRegistration = await signIn(rotated.accounts)
  const oldAccount = await rotated.accounts.catalogAccount()
  await rotated.accounts.signIn(session, {
    target: { id: rotatedRegistration.id, connectionId: rotatedRegistration.connectionId },
  })
  const rotatedView = await rotated.accounts.view()
  const current = rotatedView.registrations.find(account => account.id === rotatedRegistration.id)
  await rotated.catalogStore.save(rotatedRegistration.id, current.connectionId, [{ id: 'newer', name: 'Newer' }], 5)
  const writesBeforeStale = rotated.credentials.writes.length
  const staleCatalog = new ModelCatalog(async () => Response.json({ models: [] }), () => false, rotated.catalogStore)
  const staleModels = await staleCatalog.read(oldAccount, undefined, true)
  assert.equal(staleModels.size, 0)
  assert.equal(rotated.credentials.writes.length, writesBeforeStale)
  assert.deepEqual((await rotated.catalogStore.read(
    rotatedRegistration.id, current.connectionId)).entries.map(entry => entry.id), ['newer'])
  assert.equal(await rotated.catalogStore.read(rotatedRegistration.id, oldAccount.connectionId), undefined)
  staleCatalog.close()
  assert.deepEqual(rotated.credentials.nested, [])
})

test('publish workflow root allowlist matches the 22-file package manifest', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const workflow = readFileSync(join(root, '.github', 'workflows', 'publish.yml'), 'utf8')
  const match = workflow.match(/const rootFiles = new Set\(\[([^\]]*)\]\);/)
  assert.ok(match)
  const rootFiles = new Set([...match[1].matchAll(/'([^']+)'/g)].map(entry => entry[1]))
  assert.deepEqual([...rootFiles].sort(), [
    'CHANGELOG.md', 'LICENSE', 'README.en.md', 'README.md', 'cordis.patch.yml', 'package.json',
  ])
  const walk = directory => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
    const path = join(directory, entry.name)
    return entry.isDirectory() ? walk(path) : [path]
  })
  const sourceFiles = walk(join(root, 'src')).map(file => relative(root, file).split(sep).join('/'))
  const expected = [
    ...sourceFiles,
    ...[...rootFiles].filter(name => existsSync(join(root, name))),
  ].sort()
  assert.equal(expected.length, 22)
  const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  assert.ok(manifest.files.includes('src'))
  assert.ok(manifest.files.includes('CHANGELOG.md'))
})
