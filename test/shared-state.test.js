import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { Accounts } from '../src/accounts.js'
import { issuer } from '../src/http.js'
import { LocalSettings } from '../src/local-settings.js'
import { planScope } from '../src/oauth.js'

const accountKey = 'account'
const settingsKey = 'settings'
const discovery = `${issuer}/.well-known/openid-configuration`
const revocation = `${issuer}/fixture/revoke`
const tokenEndpoint = `${issuer}/api/accounts/oauth/token`
const scopes = [planScope, 'resource.invoke']
const protection = {
  seal: async data => Buffer.from(data.map(byte => byte ^ 0xa5)),
  open: async data => Buffer.from(data.map(byte => byte ^ 0xa5)),
}

function fixture({ revoke = () => new Response(null, { status: 200 }), expire = false } = {}) {
  const records = new Map()
  const failedWrites = new Map()
  const revocations = []
  const refreshes = []
  let loginCount = 0
  let tail = Promise.resolve()

  function reopen(encryption = protection) {
    let snapshot = new Map(records)
    const credentials = {
      readRecord: async key => snapshot.get(key),
      modifyRecord(key, update) {
        const run = tail.then(async () => {
          if (failedWrites.get(key) === 'before') {
            failedWrites.delete(key)
            throw new Error('Synthetic pre-write failure')
          }
          snapshot = new Map(records)
          const next = await update(snapshot.get(key))
          if (next !== undefined) {
            if (failedWrites.delete(key)) throw new Error('Synthetic save failure')
            records.set(key, next)
            snapshot.set(key, next)
          }
          return snapshot.get(key)
        })
        tail = run.catch(() => undefined)
        return run
      },
    }
    const accounts = new Accounts({
      credentials, key: accountKey, installationKey: 'installation', protection: encryption,
      login: async ({ clientId = `client-${++loginCount}` }) => ({
        clientId, subject: 'synthetic-user', idToken: 'synthetic-id',
        tokens: { access: `access-${clientId}`, refresh: `refresh-${clientId}`, scopes, expiresAt: expire ? 1 : Date.now() + 600_000 },
      }),
      fetcher: async (url, { body, signal }) => {
        if (url === discovery) return Response.json({ issuer, revocation_endpoint: revocation })
        if (url === tokenEndpoint) {
          refreshes.push(body.get('client_id'))
          return Response.json({ access_token: 'rotated-access', refresh_token: 'rotated-refresh', expires_in: 600 })
        }
        assert.equal(url, revocation)
        revocations.push([body.get('client_id'), body.get('token')])
        return revoke(signal)
      },
    })
    const local = new LocalSettings(credentials, settingsKey)
    const notices = []
    const session = { signal: new AbortController().signal, notify: notice => notices.push(notice.code) }
    return {
      accounts, local, session, notices,
      async observe() {
        snapshot = new Map(records)
        await accounts.credentialsChanged()
      },
    }
  }

  return { reopen, revocations, refreshes, failWrite: (key, stage = 'after') => failedWrites.set(key, stage) }
}

async function activeTarget(accounts) {
  const { active, registrations } = await accounts.view()
  const { id, connectionId } = registrations.find(registration => registration.id === active)
  return { id, connectionId }
}

test('a slow remote revocation cannot hold the shared lock or keep the old connection available', { timeout: 5_000 }, async () => {
  const sent = Promise.withResolvers()
  const hold = Promise.withResolvers()
  const { reopen, revocations } = fixture({ revoke: () => {
    sent.resolve()
    return hold.promise
  } })
  const first = reopen()
  await first.accounts.signIn(first.session)
  const observer = reopen()
  const old = await observer.accounts.access()
  const oldStream = await observer.accounts.requestSignal(old)
  const target = await activeTarget(first.accounts)
  const disconnect = first.accounts.signOut(first.session, target)
  let replacementStream

  try {
    await sent.promise
    assert.deepEqual(first.notices, ['DISCONNECTING'])
    assert.equal((await first.accounts.view()).registrations[0].state, 'disconnect-pending')
    // The observer has yet to receive a watcher event. The request gate still sees
    // the committed disconnect and propagates it through its next snapshot.
    assert.equal((await observer.accounts.access()).connectionId, old.connectionId)
    await assert.rejects(observer.accounts.requestSignal(old), { code: 'ACCOUNT_CHANGED' })
    await observer.observe()
    assert.equal(oldStream.aborted, true)
    await assert.rejects(observer.accounts.access(), { code: 'SIGN_IN_REQUIRED' })
    const pending = await activeTarget(observer.accounts)
    assert.notEqual(pending.connectionId, target.connectionId)
    await assert.rejects(observer.accounts.signIn(observer.session, { target: pending }), { code: 'ACCOUNT_CHANGED' })
    await assert.rejects(observer.accounts.signOut(observer.session, pending), { code: 'REVOCATION_BUSY' })
    await observer.local.configure({ automaticTitles: true })
    assert.equal((await observer.local.read()).settings.automaticTitles, true)

    await observer.accounts.signIn(observer.session, { addAccount: true })
    const replacement = await observer.accounts.access()
    replacementStream = await observer.accounts.requestSignal(replacement)
    assert.notEqual(replacement.registrationId, target.id)
  } finally {
    hold.resolve(new Response(null, { status: 200 }))
    await disconnect
  }

  await observer.observe()
  assert.equal(replacementStream.aborted, false)
  assert.deepEqual(first.notices, ['DISCONNECTING', 'DISCONNECTED'])
  const { registrations } = await observer.accounts.view()
  assert.equal(registrations.find(registration => registration.id === target.id).state, 'disconnected')
  assert.deepEqual(revocations, [['client-1', 'refresh-client-1']])

  await observer.accounts.select(target.id)
  const detached = await activeTarget(observer.accounts)
  await observer.accounts.signIn(observer.session, { target: detached })
  const reconnected = await observer.accounts.access()
  assert.equal(reconnected.registrationId, target.id)
  assert.notEqual(reconnected.connectionId, detached.connectionId)
  await assert.rejects(observer.accounts.signOut(observer.session, detached), { code: 'ACCOUNT_CHANGED' })
  assert.deepEqual(revocations, [['client-1', 'refresh-client-1']])
})

test('failed writes stay local to their stage and revocation can resume after an abandoned lease', async t => {
  const sent = Promise.withResolvers()
  const hold = Promise.withResolvers()
  let attempt = 0
  const { reopen, revocations, failWrite } = fixture({ revoke: () => {
    attempt++
    if (attempt === 1) return new Response(null, { status: 400 })
    if (attempt === 3) return new Response(null, { status: 200 })
    sent.resolve()
    return hold.promise
  } })
  const first = reopen()
  await first.accounts.signIn(first.session)
  const former = await first.accounts.requestSignal(await first.accounts.access())
  const target = await activeTarget(first.accounts)

  failWrite(accountKey)
  await assert.rejects(first.accounts.signOut(first.session, target), /Synthetic save failure/)
  assert.deepEqual(revocations, [])
  assert.deepEqual(first.notices, [])
  assert.equal(former.aborted, false)
  assert.deepEqual(await activeTarget(first.accounts), target)

  await first.accounts.signOut(first.session, target)
  assert.deepEqual(first.notices, ['DISCONNECTING', 'REVOCATION_UNCONFIRMED'])
  assert.equal(former.aborted, true)
  const reopened = reopen()
  const pending = await activeTarget(reopened.accounts)
  await assert.rejects(reopened.accounts.signOut(reopened.session, target), { code: 'ACCOUNT_CHANGED' })
  await assert.rejects(reopened.accounts.access(), { code: 'SIGN_IN_REQUIRED' })
  const interrupted = reopened.accounts.signOut(reopened.session, pending)
  await sent.promise
  failWrite(accountKey)
  hold.resolve(new Response(null, { status: 200 }))
  await interrupted
  assert.deepEqual(reopened.notices, ['DISCONNECTING', 'REVOCATION_UNCONFIRMED'])

  const recovered = reopen()
  await assert.rejects(recovered.accounts.signOut(recovered.session, pending), { code: 'REVOCATION_BUSY' })
  const afterExpiry = Date.now() + 76_000
  t.mock.method(Date, 'now', () => afterExpiry)
  await recovered.accounts.signOut(recovered.session, pending)
  assert.equal((await recovered.accounts.view()).registrations[0].state, 'disconnected')
  assert.deepEqual(await recovered.accounts.read(), { clientId: 'client-1', subject: 'synthetic-user', connectionId: pending.connectionId })
  assert.deepEqual(revocations, [1, 2, 3].map(() => ['client-1', 'refresh-client-1']))
})

test('observers drop removed decrypted registrations and discard a late decrypt without cancelling another connection', async () => {
  const { reopen } = fixture()
  const writer = reopen()
  await writer.accounts.signIn(writer.session)
  const removed = await activeTarget(writer.accounts)
  await writer.accounts.signIn(writer.session, { addAccount: true })
  const observer = reopen()
  await observer.accounts.view()
  assert.equal(observer.accounts.decoded.has(removed.id), true)

  const decrypting = Promise.withResolvers()
  const hold = Promise.withResolvers()
  const idle = reopen({ ...protection, async open(data) {
    const raw = await protection.open(data)
    if (JSON.parse(raw.toString('utf8')).connectionId === removed.connectionId) {
      decrypting.resolve()
      await hold.promise
    }
    return raw
  } })
  const reading = idle.accounts.view()
  const live = await observer.accounts.access()
  const stream = await observer.accounts.requestSignal(live)
  try {
    await decrypting.promise
    await writer.accounts.remove(removed.id, removed.connectionId, () => {}, writer.session.signal)
    await Promise.all([observer.observe(), idle.observe()])
  } finally {
    hold.resolve()
    await reading
  }
  assert.equal(observer.accounts.decoded.has(removed.id), false)
  assert.equal(idle.accounts.decoded.has(removed.id), false)
  assert.equal(observer.accounts.decoded.has(live.registrationId), true)
  assert.equal(stream.aborted, false)
})

test('an explicit shared resume clears persisted and unsaved pauses without affecting another registration', async () => {
  const { reopen, failWrite } = fixture()
  const first = reopen()
  const second = reopen()
  const code = 'subscription_sharing_usage_limit_exceeded'
  const paused = async (client, id) => client.local.usageView(await client.local.read(), id).paused
  await first.local.record('selected', { inputTokens: 10, cacheReadTokens: 7 })
  await first.local.limit('selected')
  await first.local.limit('other')
  await second.observe()
  await assert.rejects(first.local.assertAvailable('selected'), { code, localPause: true })
  await assert.rejects(second.local.assertAvailable('selected'), { code, localPause: true })

  failWrite(settingsKey)
  await assert.rejects(second.local.resume('selected'), /Synthetic save failure/)
  assert.equal(await paused(second, 'selected'), true)
  await second.local.resume('selected')
  await first.observe()
  await first.local.assertAvailable('selected')
  await second.local.assertAvailable('selected')
  assert.equal(await paused(first, 'selected'), false)
  assert.equal(await paused(second, 'selected'), false)
  await assert.rejects(first.local.assertAvailable('other'), { code })
  assert.equal(first.local.usageView(await first.local.read(), 'selected').cacheReadTokens, 7)

  for (const [stage, failure] of [['before', /Synthetic pre-write failure/], ['after', /Synthetic save failure/]]) {
    const availability = await first.local.assertAvailable('selected')
    failWrite(settingsKey, stage)
    await assert.rejects(first.local.limit('selected', undefined, availability), failure)
    assert.equal(await paused(first, 'selected'), true)
    await assert.rejects(first.local.assertAvailable('selected'), { code, localPause: true })
    await second.local.assertAvailable('selected')
    failWrite(settingsKey)
    await assert.rejects(second.local.resume('selected'), /Synthetic save failure/)
    await first.observe()
    assert.equal(await paused(first, 'selected'), true)
    await second.local.resume('selected')
    await first.observe()
    await first.local.assertAvailable('selected')
    assert.equal(await paused(first, 'selected'), false)
  }
})

test('an old limit response cannot replace a shared resume or a newer local pause', async () => {
  const { reopen, failWrite } = fixture()
  const first = reopen()
  const second = reopen()
  const id = 'selected'
  const oldRequest = await first.local.assertAvailable(id)
  await second.local.resume(id)

  // The transaction must see the resume even before the writer gets a watcher notification.
  await first.local.limit(id, undefined, oldRequest)
  assert.equal((await first.local.read()).usage[id].limitedAt, undefined)
  const resumedRequest = await first.local.assertAvailable(id)
  failWrite(settingsKey, 'before')
  await assert.rejects(first.local.limit(id, undefined, resumedRequest), /Synthetic pre-write failure/)
  failWrite(settingsKey, 'before')
  await assert.rejects(first.local.limit(id, undefined, oldRequest), /Synthetic pre-write failure/)
  await assert.rejects(first.local.assertAvailable(id), { code: 'subscription_sharing_usage_limit_exceeded', localPause: true })
  await second.local.assertAvailable(id)

  await second.local.resume(id)
  await first.observe()
  await first.local.assertAvailable(id)
})

test('a local pause follows its registration across a shared account switch', async () => {
  const { reopen, failWrite } = fixture()
  const first = reopen()
  await first.accounts.signIn(first.session)
  const selected = await activeTarget(first.accounts)
  const second = reopen()
  const availability = await first.local.assertAvailable(selected.id)
  const isCurrent = () => first.accounts.isCurrentRegistration(selected.id, selected.connectionId)
  failWrite(settingsKey, 'before')
  await assert.rejects(first.local.limit(selected.id, isCurrent, availability), /Synthetic pre-write failure/)

  await second.accounts.signIn(second.session, { addAccount: true })
  const other = await activeTarget(second.accounts)
  await first.observe()
  assert.deepEqual(await activeTarget(first.accounts), other)
  await first.local.assertAvailable(other.id)
  await second.local.assertAvailable(other.id)
  await second.accounts.select(selected.id)
  const reselected = await activeTarget(second.accounts)
  await first.observe()
  assert.equal(reselected.id, selected.id)
  assert.notEqual(reselected.connectionId, selected.connectionId)
  await assert.rejects(first.local.assertAvailable(reselected.id), { code: 'subscription_sharing_usage_limit_exceeded', localPause: true })
  await first.local.limit(reselected.id, isCurrent, availability)
  await second.observe()
  await second.local.assertAvailable(reselected.id)
  await second.local.resume(reselected.id)
  await first.observe()
  await first.local.assertAvailable(reselected.id)
  await second.local.assertAvailable(reselected.id)
})

test('model access binds a registration and connection before touching expiring tokens', async () => {
  const { reopen, refreshes } = fixture({ expire: true })
  const owner = reopen()
  await owner.accounts.signIn(owner.session)
  const former = await activeTarget(owner.accounts)
  const stale = reopen()
  await owner.accounts.signIn(owner.session, { addAccount: true })
  const current = await activeTarget(owner.accounts)
  await assert.rejects(owner.accounts.accessRegistration(former.id, former.connectionId), { code: 'ACCOUNT_CHANGED' })
  await assert.rejects(owner.accounts.accessRegistration(current.id, former.connectionId), { code: 'ACCOUNT_CHANGED' })
  await assert.rejects(stale.accounts.accessRegistration(former.id, former.connectionId), { code: 'ACCOUNT_CHANGED' })
  assert.deepEqual(refreshes, [])
  assert.equal((await owner.accounts.accessRegistration(current.id, current.connectionId)).tokens.access, 'rotated-access')
  assert.deepEqual(refreshes, ['client-2'])
})
