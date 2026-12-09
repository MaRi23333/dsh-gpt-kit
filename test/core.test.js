import assert from 'node:assert/strict'
import { generateKeyPairSync, sign } from 'node:crypto'
import test from 'node:test'
import { Accounts } from '../src/accounts.js'
import { issuer, resource } from '../src/http.js'
import { LocalSettings } from '../src/local-settings.js'
import { ModelCatalog } from '../src/models.js'
import { createAuthorization, exchangeAuthorization, planScope, readCallback } from '../src/oauth.js'
import { providerId, responsesRequest } from '../src/request.js'
import { streamResponse, tokenUsage } from '../src/responses.js'
import { createTransport } from '../src/transport.js'

const callback = 'http://127.0.0.1:1455/auth/callback'
const hostId = 'urn:uuid:5f9a654d-7847-40bf-a184-569bbcccc628'
const clientId = 'oaiapp_fixture'
const scopes = ['openid', 'resource.invoke', planScope]
const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'fixture', alg: 'RS256', use: 'sig' }
const json = (data, status = 200) => Response.json(data, { status })

function jwt(attempt, extra = {}) {
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const head = encode({ alg: 'RS256', kid: 'fixture' })
  const body = encode({ iss: issuer, aud: clientId, nonce: attempt.nonce, sub: 'synthetic-user', exp: Math.floor(Date.now() / 1000) + 600, ...extra })
  return `${head}.${body}.${sign('RSA-SHA256', Buffer.from(`${head}.${body}`), privateKey).toString('base64url')}`
}

function authFetch(attempt, payload, captures = []) {
  return async (url, options) => {
    captures.push([url, options])
    assert.equal(options.redirect, 'error')
    if (url === `${issuer}/api/accounts/oauth/token`) {
      return json({ id_token: jwt(attempt), token_type: 'Bearer', access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 600, scope: scopes.join(' '), ...payload })
    }
    if (url === `${issuer}/.well-known/openid-configuration`) return json({ issuer, jwks_uri: `${issuer}/.well-known/jwks.json` })
    if (url === `${issuer}/.well-known/jwks.json`) return json({ keys: [jwk] })
    throw new Error(`Unmocked endpoint ${url}`)
  }
}

test('validates authorization and reuses the issued client on the next login', async () => {
  const attempt = createAuthorization(callback, hostId)
  const auth = new URL(attempt.url)
  assert.equal(auth.origin, issuer)
  assert.equal(auth.searchParams.get('client_id'), 'dynamic_agent_client')
  assert.equal(auth.searchParams.get('ext_agent_host_id'), hostId)
  assert.equal(auth.searchParams.get('resource'), resource)
  assert.ok(auth.searchParams.get('agent_name_hint'))
  assert.equal(auth.searchParams.get('code_challenge_method'), 'S256')
  assert.ok(auth.searchParams.get('scope').includes(planScope))
  const result = readCallback(attempt, `${callback}?state=${attempt.state}&code=fixture-code&client_id=${clientId}`)
  const calls = []
  const account = await exchangeAuthorization(attempt, result, { fetcher: authFetch(attempt, {}, calls) })
  assert.equal(account.subject, 'synthetic-user')
  assert.equal(account.idToken, jwt(attempt))
  assert.equal(account.tokens.access, 'fixture-access')
  const [, { body }] = calls[0]
  assert.equal(body.get('code_verifier'), attempt.verifier)
  assert.equal(body.get('client_id'), clientId)
  assert.equal(body.get('redirect_uri'), callback)
  const again = createAuthorization(callback, hostId, clientId)
  assert.equal(new URL(again.url).searchParams.get('client_id'), clientId)
  assert.equal(new URL(again.url).searchParams.has('agent_name_hint'), false)
  assert.equal(new URL(again.url).searchParams.has('prompt'), false)
  const consent = new URL(createAuthorization(callback, hostId, clientId, true).url)
  assert.equal(consent.searchParams.get('prompt'), 'consent')
  assert.equal(consent.searchParams.get('client_id'), clientId)
  assert.notEqual(again.state, attempt.state)
  assert.equal(readCallback(again, `${callback}?state=${again.state}&code=second`).clientId, clientId)
  assert.throws(() => readCallback(again, `${callback}?state=${again.state}&code=fake&client_id=another`), { code: 'INVALID_CALLBACK' })
  assert.throws(() => readCallback(again, `${callback}?state=bad&code=fake`), { code: 'INVALID_CALLBACK' })
  assert.throws(() => readCallback(again, `${callback}?state=${again.state}&error=access_denied`), { code: 'AUTHORIZATION_DECLINED' })
  assert.throws(() => readCallback(again, `${callback}?state=${again.state}&error=server_error`), { code: 'AUTHORIZATION_FAILED' })
})

test('rejects forged, expired, wrong-audience and wrong-nonce ID tokens', async () => {
  const attempt = createAuthorization(callback, hostId, clientId)
  const result = { code: 'fixture-code', clientId }
  const parts = jwt(attempt).split('.')
  const forged = `${parts[0]}.${parts[1]}.YWJj`
  for (const invalid of [forged, jwt(attempt, { aud: 'wrong-client' }), jwt(attempt, { exp: 1 }), jwt(attempt, { nonce: 'wrong-nonce' })]) {
    await assert.rejects(exchangeAuthorization(attempt, result, { fetcher: authFetch(attempt, { id_token: invalid }) }), { code: 'INVALID_ID_TOKEN' })
  }
})

test('retains identity without a plan-use grant', async () => {
  const attempt = createAuthorization(callback, hostId)
  const account = await exchangeAuthorization(attempt, { code: 'code', clientId }, { fetcher: authFetch(attempt, { scope: 'openid profile' }) })
  assert.equal(account.subject, 'synthetic-user')
  assert.ok(account.idToken)
  assert.equal(account.tokens, undefined)
})

test('allows only a small signed ID token clock skew', async () => {
  const now = Math.floor(Date.now() / 1000) * 1000
  const seconds = now / 1000
  const attempt = createAuthorization(callback, hostId, clientId)
  const result = { code: 'fixture-code', clientId }
  for (const claims of [{ exp: seconds - 59 }, { nbf: seconds + 60 }]) {
    const account = await exchangeAuthorization(attempt, result, { now, fetcher: authFetch(attempt, { id_token: jwt(attempt, claims) }) })
    assert.equal(account.subject, 'synthetic-user')
  }
  for (const claims of [{ exp: seconds - 60 }, { nbf: seconds + 61 }]) {
    await assert.rejects(exchangeAuthorization(attempt, result, { now, fetcher: authFetch(attempt, { id_token: jwt(attempt, claims) }) }), { code: 'INVALID_ID_TOKEN' })
  }
})

function credentialsFixture() {
  const records = new Map()
  let tail = Promise.resolve()
  return {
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

const fakeProtection = {
  seal: async data => Buffer.from(data.map(byte => byte ^ 0xa5)),
  open: async data => Buffer.from(data.map(byte => byte ^ 0xa5)),
}

test('persists registration, serializes token rotation, and clears tokens after revocation', async () => {
  const credentials = credentialsFixture()
  const attempts = []
  let refreshes = 0
  let revocations = 0
  const accounts = new Accounts({
    credentials, key: 'account', installationKey: 'installation', protection: fakeProtection,
    login: async ({ hostId, clientId: registration, requestConsent, idTokenHint }) => {
      attempts.push([hostId, registration, requestConsent, idTokenHint])
      return { clientId, subject: 'synthetic-user', idToken: 'mock-id-token', tokens: { access: 'old-access', refresh: 'old-refresh', scopes, expiresAt: 1 } }
    },
    fetcher: async (url, { body }) => {
      if (url === `${issuer}/.well-known/openid-configuration`) return json({ issuer, revocation_endpoint: `${issuer}/api/accounts/oauth/revoke` })
      if (url === `${issuer}/api/accounts/oauth/revoke`) {
        assert.equal(body.get('token'), 'new-refresh')
        assert.equal(body.get('client_id'), clientId)
        return new Response(null, { status: ++revocations === 1 ? 503 : 200 })
      }
      assert.equal(url, `${issuer}/api/accounts/oauth/token`)
      refreshes++
      assert.equal(body.get('refresh_token'), 'old-refresh')
      return json({ access_token: 'new-access', refresh_token: 'new-refresh', expires_in: 600 })
    },
  })
  const session = { signal: new AbortController().signal, notify() {}, commit: record => credentials.modifyRecord('account', async () => record) }
  await accounts.signIn(session)
  const [target] = (await accounts.view()).registrations
  await accounts.signIn(session, { target, requestConsent: true })
  assert.deepEqual(attempts[1], [attempts[0][0], clientId, true, 'mock-id-token'])
  assert.equal(attempts[0][2], false)
  const stored = await credentials.readRecord('account')
  const ciphertext = Buffer.from(stored.payload.records[stored.payload.active], 'base64')
  assert.equal(ciphertext.includes(Buffer.from('old-refresh')), false)
  assert.equal(ciphertext.includes(Buffer.from('mock-id-token')), false)
  const [first, second] = await Promise.all([accounts.access(), accounts.access()])
  assert.equal(refreshes, 1)
  assert.equal(first.tokens.access, 'new-access')
  assert.equal(second.tokens.access, 'new-access')
  assert.equal((await accounts.read()).tokens.refresh, 'new-refresh')
  await assert.rejects(accounts.access({ ...first, connectionId: 'different' }), { code: 'ACCOUNT_CHANGED' })
  await accounts.signOut(session, { id: first.registrationId, connectionId: first.connectionId })
  assert.equal(revocations, 2)
  const disconnected = await accounts.read()
  assert.notEqual(disconnected.connectionId, first.connectionId)
  assert.deepEqual(disconnected, { clientId, subject: 'synthetic-user', connectionId: disconnected.connectionId })
  await assert.rejects(accounts.access(), { code: 'SIGN_IN_REQUIRED' })
})

async function expiringRegistration(fetcher) {
  const credentials = credentialsFixture()
  const session = { signal: new AbortController().signal, notify() {} }
  const logins = []
  const accounts = new Accounts({
    credentials, key: 'account', installationKey: 'installation', protection: fakeProtection,
    login: async options => {
      logins.push([options.clientId, options.idTokenHint])
      return {
        clientId, subject: 'synthetic-user', idToken: 'retained-identity',
        tokens: { access: 'old-access', refresh: 'old-refresh', scopes, expiresAt: 1 },
      }
    },
    fetcher,
  })
  await accounts.signIn(session)
  return { accounts, credentials, session, logins }
}

test('requires sign-in again after terminal refresh errors or an unusable replacement', async () => {
  const terminal = ['invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired',
    'refresh_token_invalidated', 'refresh_token_reused']
  const responses = [
    ...terminal.map(code => [code, () => json({ error: code }, 400)]),
    ['missing replacement', () => json({ access_token: 'new-access', expires_in: 3600 })],
    ['same refresh token', () => json({ access_token: 'new-access', refresh_token: 'old-refresh', expires_in: 3600 })],
    ['bad success body', () => new Response('<invalid JSON>', { status: 200 })],
  ]
  for (const [label, respond] of responses) {
    let refreshes = 0
    const { accounts, session, logins } = await expiringRegistration(async (endpoint, { body }) => {
      assert.equal(endpoint, issuer + '/api/accounts/oauth/token')
      assert.equal(body.get('grant_type'), 'refresh_token')
      assert.equal(body.get('client_id'), clientId)
      assert.equal(body.get('refresh_token'), 'old-refresh')
      assert.equal(body.get('resource'), resource)
      assert.equal(body.has('scope'), false)
      refreshes++
      return respond()
    })
    const [before] = (await accounts.view()).registrations
    await assert.rejects(accounts.access(), { code: 'REAUTH_REQUIRED' }, label)
    const [expired] = (await accounts.view()).registrations
    assert.deepEqual(expired, { ...before, state: 'expired' }, label)
    assert.equal((await accounts.read()).tokens, undefined, label)
    await assert.rejects(accounts.access(), { code: 'REAUTH_REQUIRED' }, label)
    assert.equal(refreshes, 1, label)
    await accounts.signIn(session, { target: expired })
    assert.deepEqual(logins[1], [clientId, 'retained-identity'], label)
    assert.equal((await accounts.view()).active, before.id, label)
  }
})

test('keeps saved credentials after transient refresh failures or an invalid client', async () => {
  const interruptedResponse = error => new Response(new ReadableStream({
    pull(controller) { controller.error(error) },
  }))
  const failures = [
    [() => interruptedResponse(new TypeError('fixture body disconnected')), { name: 'TypeError' }],
    [() => interruptedResponse(new DOMException('fixture body timed out', 'TimeoutError')), { name: 'TimeoutError' }],
    [() => { throw new TypeError('fixture network failure') }, { name: 'TypeError' }],
    [() => json({ error: 'invalid_grant' }, 503), { status: 503 }],
    [() => json({ error: 'invalid_client' }, 400), { code: 'invalid_client' }],
  ]
  for (const [respond, error] of failures) {
    const { accounts, credentials } = await expiringRegistration(respond)
    const before = await credentials.readRecord('account')
    await assert.rejects(accounts.access(), error)
    assert.deepEqual(await credentials.readRecord('account'), before)
  }
})

test('isolates accounts with the same email and aborts requests on selection', async () => {
  const credentials = credentialsFixture()
  let issued = 0
  const accounts = new Accounts({
    credentials, key: 'account', installationKey: 'installation', protection: fakeProtection,
    login: async () => {
      issued++
      return {
        clientId: `issued-${issued}`, subject: 'fixture', email: 'workspace@example.test', idToken: 'id-for-workspace',
        tokens: { access: `access-${issued}`, refresh: `refresh-${issued}`, expiresAt: Date.now() + 600_000, scopes },
      }
    },
  })
  const session = { signal: new AbortController().signal, notify() {} }
  await accounts.signIn(session)
  const first = await accounts.access()
  const request = await accounts.requestSignal(first)
  await accounts.signIn(session, { addAccount: true })
  const other = await accounts.access()
  assert.equal(request.aborted, true)
  assert.notEqual(first.registrationId, other.registrationId)
  assert.equal((await accounts.view()).registrations.length, 2)
  assert.equal(other.tokens.access, 'access-2')
  await assert.rejects(accounts.access(first), { code: 'ACCOUNT_CHANGED' })
  await accounts.select(first.registrationId)
  const restored = await accounts.access()
  assert.equal(restored.tokens.access, 'access-1')
  assert.notEqual(restored.connectionId, first.connectionId)
  const reopened = new Accounts({ credentials, key: 'account', installationKey: 'installation', protection: fakeProtection })
  assert.equal((await reopened.access()).tokens.access, 'access-1')
})

test('usage pauses stay bound to the registration and settings preserve a saved proxy', async () => {
  const credentials = credentialsFixture()
  const local = new LocalSettings(credentials, 'settings')
  await local.configure({ proxy: 'https://proxy.example.test:8443/', automaticTitles: true })
  await assert.rejects(local.configure({ proxy: 'http://user:secret@proxy.example.test' }), { code: 'INVALID_PROXY' })
  await local.record('a', { inputTokens: 12, outputTokens: 7, cacheReadTokens: 8 })
  await local.limit('a')
  await local.limit('a')
  await local.assertAvailable('b')
  const reopened = new LocalSettings(credentials, 'settings')
  await assert.rejects(reopened.assertAvailable('a'), { code: 'subscription_sharing_usage_limit_exceeded' })
  assert.equal((await reopened.read()).settings.proxy, 'https://proxy.example.test:8443')
  const view = reopened.usageView(await reopened.read(), 'a')
  assert.equal(view.calls, 1)
  assert.equal(view.cacheReadTokens, 8)
  await reopened.resume('a')
  await reopened.assertAvailable('a')
  await reopened.acknowledgeWelcome()
  assert.equal((await reopened.read()).welcomeSeen, true)
})

test('groups usage by local calendar day and preserves totals without daily history', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date(2026, 9, 31, 23, 59).getTime() })
  const credentials = credentialsFixture()
  const oldTotal = { calls: 4, inputTokens: 400, cacheReadTokens: 600, updatedAt: Date.now() - 1_000 }
  await credentials.modifyRecord('settings', async () => ({ kind: 'grant', payload: { version: 1, usage: { a: oldTotal } } }))
  const local = new LocalSettings(credentials, 'settings')
  const reopened = new LocalSettings(credentials, 'settings')
  const view = async (id = 'a') => reopened.usageView(await reopened.read(), id)
  const initial = await view()
  assert.equal(initial.calls, 4)
  assert.equal(initial.updatedAt, oldTotal.updatedAt)
  assert.equal(initial.today.calls, 0)
  assert.equal(initial.today.partial, true)
  assert.equal(initial.week.calls, 0)
  assert.equal(initial.week.partial, true)
  assert.equal(initial.daily.length, 7)
  assert.equal(initial.daily[0].date, '2026-10-25')
  assert.equal(initial.daily.at(-1).date, '2026-10-31')
  assert.ok(initial.daily.every(day => day.usage === null))

  await local.record('a', { inputTokens: 80, cacheReadTokens: 20, outputTokens: 7 })
  t.mock.timers.setTime(new Date(2026, 10, 1).getTime())
  await Promise.all([
    local.record('a', { inputTokens: 18, cacheReadTokens: 72, cacheWriteTokens: 10 }),
    local.record('a', { inputTokens: 50 }),
    local.record('b', { inputTokens: 900 }),
  ])
  const next = await view()
  assert.deepEqual(next.today, { calls: 2, inputTokens: 68, outputTokens: 0, cacheReadTokens: 72,
    cacheWriteTokens: 10, reasoningTokens: 0, updatedAt: Date.now(), partial: false })
  assert.deepEqual(next.week, { calls: 3, inputTokens: 148, outputTokens: 7, cacheReadTokens: 92,
    cacheWriteTokens: 10, reasoningTokens: 0, updatedAt: Date.now(), partial: true })
  assert.equal(next.calls, 7)
  assert.equal(next.inputTokens, 548)
  assert.equal(next.cacheReadTokens, 692)
  assert.deepEqual(next.daily.map(day => day.date), [
    '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30', '2026-10-31', '2026-11-01',
  ])
  assert.deepEqual(next.daily.map(day => day.usage?.calls ?? null), [null, null, null, null, null, 1, 2])
  assert.deepEqual(next.daily[5].usage, { calls: 1, inputTokens: 80, outputTokens: 7, cacheReadTokens: 20,
    cacheWriteTokens: 0, reasoningTokens: 0, updatedAt: new Date(2026, 9, 31, 23, 59).getTime() })
  const { partial: _partial, ...todayUsage } = next.today
  assert.deepEqual(next.daily.at(-1).usage, todayUsage)
  const other = await view('b')
  assert.equal(other.week.inputTokens, 900)
  assert.deepEqual(other.daily.map(day => day.usage?.inputTokens ?? null), [null, null, null, null, null, null, 900])
  assert.equal(other.daily.at(-1).usage.cacheReadTokens, 0)

  t.mock.timers.setTime(new Date(2026, 10, 6, 23, 59).getTime())
  assert.equal((await view()).week.calls, 3)
  t.mock.timers.setTime(new Date(2026, 10, 7).getTime())
  const expired = await view()
  assert.equal(expired.today.calls, 0)
  assert.equal(expired.today.updatedAt, undefined)
  assert.equal(expired.week.calls, 2)
  assert.equal(expired.week.partial, false)
  assert.equal(expired.daily[0].date, '2026-11-01')
  assert.deepEqual(expired.daily.map(day => day.usage?.calls ?? null), [2, null, null, null, null, null, null])
  assert.equal(expired.calls, 7)
  await local.record('a', { inputTokens: 1 })
  assert.equal(Object.keys((await local.read()).usage.a.daily).length, 2)
  assert.equal((await view()).calls, 8)
  await reopened.removeRegistration('a')
  assert.equal(Object.hasOwn((await reopened.read()).usage, 'a'), false)
  assert.equal((await view('b')).calls, 1)
})

test('applies the configured proxy only to official OpenAI transport', async () => {
  const local = new LocalSettings(credentialsFixture(), 'settings')
  const seen = []
  const transport = createTransport(local, () => ({ 'user-agent': 'fixture-host' }), async (_endpoint, options) => {
    seen.push(options)
    return json({ ok: true })
  })
  try {
    await transport.request(resource + '/models', { headers: { authorization: 'Bearer fixture' } })
    assert.equal(seen[0].dispatcher, undefined)
    await local.configure({ proxy: 'http://127.0.0.1:8080' })
    await transport.request(issuer + '/.well-known/openid-configuration', {})
    assert.ok(seen[1].dispatcher)
    assert.equal(seen[1].headers['user-agent'], 'fixture-host')
    assert.equal(seen[1].redirect, 'error')
    await assert.rejects(transport.request('https://example.test/v1/models', {}), { code: 'INVALID_OPENAI_ENDPOINT' })
    assert.equal(seen.length, 2)
  } finally {
    await transport.close()
  }
})

test('reports visible models in their account catalog order', async () => {
  const catalog = new ModelCatalog(async (url, options) => {
    assert.equal(url, `${resource}/models`)
    assert.equal(options.headers.authorization, 'Bearer model-access')
    assert.equal(options.redirect, 'error')
    return json({ models: [
      { visibility: 'list', slug: 'second', display_name: 'Second', context_window: 90_000 },
      { visibility: 'hidden', slug: 'hidden' }, { visibility: 'list', slug: 'first' },
    ] })
  })
  const models = await catalog.read({ connectionId: 'model-owner', tokens: { access: 'model-access' } })
  assert.deepEqual([...models.keys()], ['second', 'first'])
  assert.equal(models.get('second').context.contextWindow, 90_000)
  assert.equal(models.get('first').context, undefined)
})

test('offers documented modalities and reasoning without inferring a plan context limit', async () => {
  const catalog = new ModelCatalog(async () => json({ models: [
    { visibility: 'list', slug: 'gpt-6.2-sol', display_name: 'GPT-6.2 Sol' },
    { visibility: 'list', slug: 'future-model' },
  ] }), () => true)
  const models = await catalog.read({ connectionId: 'active', tokens: { access: 'access' } })
  assert.deepEqual(models.get('gpt-6.2-sol').inputModalities, ['text', 'image'])
  assert.equal(models.get('gpt-6.2-sol').context, undefined)
  assert.ok(models.get('gpt-6.2-sol').reasoning.efforts.some(effort => effort.id === 'xhigh'))
  assert.equal(models.get('future-model').inputModalities, undefined)
})

const text = value => ({ type: 'text', text: value })
const fixtureAccount = { connectionId: 'fixture-binding', tokens: { access: 'response-access' } }
const baseOptions = {
  provider: providerId, model: 'fixture-model', sessionId: 'fixture-session',
  messages: [{ role: 'system', content: [text('Use available tools.')] }, { role: 'user', content: [text('Read one item.')] }],
  tools: [{
    name: 'read_item', description: 'Read an item',
    parameters: { type: 'object', properties: { id: { type: 'string' } } },
  }],
  maxTokens: 200, temperature: 0.4,
}

function sse(...items) {
  const bytes = new TextEncoder().encode(items.map(entry => `data: ${JSON.stringify(entry)}\r\n\r\n`).join(''))
  const body = new ReadableStream({ start(controller) {
    for (let cursor = 0; cursor < bytes.length; cursor += 7) controller.enqueue(bytes.slice(cursor, cursor + 7))
    controller.close()
  } })
  return new Response(body, { headers: { 'content-type': 'text/event-stream; charset=utf-8' } })
}

const completed = (output, usage) => ({ type: 'response.completed', response: { output, usage } })
const responseText = value => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: value }] })

async function collect(iterable) {
  const events = []
  for await (const event of iterable) events.push(event)
  return events
}

test('sends the body cache key as the HTTP session ID with the same purpose boundaries', async () => {
  const sent = []
  const fetcher = async (_endpoint, { body, headers }) => {
    const key = JSON.parse(body).prompt_cache_key
    assert.equal(headers.session_id, key)
    assert.equal(Object.hasOwn(headers, 'session_id'), key !== undefined)
    sent.push(key)
    return sse(completed([responseText('Done')]))
  }
  const features = { settings: { automaticTitles: true } }
  for (const options of [baseOptions, { ...baseOptions, purpose: 'compaction' },
    { ...baseOptions, purpose: 'session-title' }, { ...baseOptions, sessionId: undefined }]) {
    await collect(streamResponse({ account: fixtureAccount, options, features, fetcher }))
  }
  const [main, compact, title, unbound] = sent
  assert.match(main, /^[a-zA-Z0-9_-]{43}$/)
  assert.equal(compact, main)
  assert.match(title, /^[a-zA-Z0-9_-]{43}$/)
  assert.notEqual(title, main)
  assert.equal(unbound, undefined)
})

test('omits the unsupported output cap for chat, compaction and opted-in titles', async () => {
  const features = { settings: { automaticTitles: true } }
  const sent = []
  const fetcher = async (_endpoint, { body }) => {
    sent.push(JSON.parse(body))
    return sse(completed([responseText('Done')]))
  }
  for (const [purpose, maxTokens] of [[undefined, 200], ['compaction', 4096], ['session-title', 64]]) {
    const options = { ...baseOptions, purpose, maxTokens }
    await collect(streamResponse({ account: fixtureAccount, options, features, fetcher }))
    const requestedCap = responsesRequest(options, fixtureAccount.connectionId, features)
    const uncapped = responsesRequest({ ...options, maxTokens: undefined }, fixtureAccount.connectionId, features)
    assert.equal(Object.hasOwn(sent.at(-1), 'max_output_tokens'), false)
    assert.deepEqual(sent.at(-1), uncapped.request)
    assert.equal(requestedCap.prefixDigest, uncapped.prefixDigest)
  }
})

test('replays plain assistant text and scopes the cache for compaction and titles', async () => {
  const sent = []
  const answer = 'First answer.'
  const message = { ...responseText(answer), id: 'msg_1', phase: 'final_answer' }
  const features = { settings: { automaticTitles: true } }
  const options = { ...baseOptions, reasoningEffort: 'high' }
  const first = await collect(streamResponse({
    account: fixtureAccount, options, features,
    fetcher: async (_endpoint, { body }) => {
      const request = JSON.parse(body)
      assert.deepEqual(request.tools.map(tool => tool.type), ['namespace'])
      sent.push(request)
      return sse(
        { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: answer },
        completed([message]),
      )
    },
  }))
  const display = first.find(chunk => chunk.type === 'block-end').block
  assert.deepEqual(display, text(answer))
  const assistant = { role: 'assistant', content: [display], source: {
    kind: 'model', provider: providerId, model: options.model, replayState: first.at(-1).replayState,
  } }
  const history = [...options.messages, assistant, { role: 'user', content: [text('Next.')] }]
  const resumed = responsesRequest({ ...options, messages: history }, fixtureAccount.connectionId, features).request
  assert.deepEqual(resumed.input.slice(0, sent[0].input.length), sent[0].input)
  const content = [{ type: 'output_text', text: answer, annotations: [] }]
  assert.deepEqual(resumed.input.at(-2), { ...message, content })
  const other = responsesRequest({ ...options, messages: history, sessionId: 'other-session' }, fixtureAccount.connectionId, features).request
  assert.deepEqual(other.input.at(-2), { type: 'message', role: 'assistant', content })
  const compact = responsesRequest({ ...options, reasoningEffort: undefined, messages: history, purpose: 'compaction' }, fixtureAccount.connectionId, features).request
  assert.equal(compact.reasoning.effort, 'high')
  assert.deepEqual(compact.tools, sent[0].tools)
  assert.equal(JSON.stringify(compact.input), JSON.stringify(resumed.input))
  assert.equal(compact.tool_choice, 'none')
  assert.equal(compact.prompt_cache_key, sent[0].prompt_cache_key)
  const title = responsesRequest({ ...options, purpose: 'session-title' }, fixtureAccount.connectionId, features).request
  assert.equal(title.tools, undefined)
  assert.notEqual(title.prompt_cache_key, sent[0].prompt_cache_key)
})

test('projects image bytes deterministically and requests host offload when the limit is exceeded', async () => {
  const attachment = { attachmentId: 'mock-image' }
  const image = { type: 'image', attachment }
  let reads = 0
  const features = {
    model: { inputModalities: ['text', 'image'] },
    attachments: { async readImageRequest(ref, target) {
      assert.equal(ref, attachment)
      assert.equal(target.width, 2048)
      reads++
      return { data: Uint8Array.of(1, 2, 3), mediaType: 'image/png' }
    } },
  }
  const options = { ...baseOptions, messages: [{ role: 'user', content: [text('Look.'), image, image] }] }
  await collect(streamResponse({
    account: fixtureAccount, options, features,
    fetcher: async (_endpoint, { body }) => {
      const [, one, two] = JSON.parse(body).input[0].content
      assert.deepEqual(one, { type: 'input_image', image_url: 'data:image/png;base64,AQID', detail: 'auto' })
      assert.deepEqual(one, two)
      return sse(completed([responseText('Seen.')]))
    },
  }))
  assert.equal(reads, 1)
  await assert.rejects(collect(streamResponse({
    account: fixtureAccount, features, options: { ...options, messages: [{ role: 'user', content: Array(25).fill(image) }] },
    fetcher: async () => assert.fail('The oversized request must not be sent.'),
  })), { code: 'IMAGE_OFFLOAD_REQUIRED', offloadImages: 1 })
})

test('streams text and continues a DSH tool call with the same request prefix', async () => {
  const requests = []
  const fetcher = async (url, opts) => {
    assert.equal(url, `${resource}/responses`)
    assert.equal(opts.headers.authorization, 'Bearer response-access')
    assert.equal(opts.redirect, 'error')
    requests.push(JSON.parse(opts.body))
    if (requests.length === 1) return sse(
      { type: 'response.output_item.done', item: { id: 'rs_1', type: 'reasoning', encrypted_content: 'opaque-fixture' } },
      { type: 'response.output_text.delta', output_index: 1, content_index: 0, delta: '正在读取' },
      completed([
        { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'Read the selected item.' }] },
        responseText('正在读取。'),
        { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'read_item', namespace: 'dsh', arguments: '{"id":"item"}' },
      ], { input_tokens: 100, output_tokens: 20, total_tokens: 120, input_tokens_details: { cached_tokens: 40 }, output_tokens_details: { reasoning_tokens: 7 } }),
    )
    return sse(completed([responseText('读取完成。')]))
  }
  const first = await collect(streamResponse({ account: fixtureAccount, options: baseOptions, fetcher }))
  const finish = first.at(-1)
  assert.equal(finish.reason.kind, 'tool-calls')
  assert.deepEqual(first.at(-2).usage, { inputTokens: 60, outputTokens: 20, totalTokens: 120, cacheReadTokens: 40, reasoningTokens: 7 })
  const assistant = { role: 'assistant', source: { provider: providerId, model: baseOptions.model, replayState: finish.replayState },
    content: first.filter(event => event.type === 'block-end').sort((a, b) => a.index - b.index).map(event => event.block) }
  const continuation = { ...baseOptions,
    messages: [...baseOptions.messages, assistant, { role: 'tool', toolCallId: 'call_1', isError: true, content: [text('Sample error')] }],
  }
  const second = await collect(streamResponse({ account: fixtureAccount, options: continuation, fetcher }))
  assert.equal(second.at(-1).reason.kind, 'stop')
  assert.equal(requests[0].input[0].role, 'developer')
  assert.equal(requests[0].store, false)
  assert.equal(requests[0].stream, true)
  assert.equal(Object.hasOwn(requests[0], 'max_output_tokens'), false)
  assert.equal(requests[0].temperature, undefined)
  assert.equal(requests[0].tools[0].type, 'namespace')
  assert.deepEqual(requests[1].tools, requests[0].tools)
  assert.equal(requests[1].prompt_cache_key, requests[0].prompt_cache_key)
  assert.deepEqual(requests[1].input.slice(0, requests[0].input.length), requests[0].input)
  assert.equal(requests[1].input.find(item => item.type === 'reasoning').encrypted_content, 'opaque-fixture')
  assert.deepEqual(requests[1].input.at(-1), { type: 'function_call_output', call_id: 'call_1', output: 'Tool execution failed.\nSample error' })

  const followUp = responsesRequest({ ...continuation, messages: [...continuation.messages,
    { role: 'assistant', content: [text('读取完成。')], source: { provider: providerId, model: baseOptions.model, replayState: second.at(-1).replayState } },
    { role: 'user', content: [text('Next item.')] },
  ] }, fixtureAccount.connectionId).request
  assert.equal(JSON.stringify(followUp.input.slice(0, requests[1].input.length)), JSON.stringify(requests[1].input))

  const differentAccount = responsesRequest(continuation, 'another-binding').request
  assert.equal(differentAccount.input.some(item => item.type === 'reasoning'), false)
  assert.notEqual(differentAccount.prompt_cache_key, requests[1].prompt_cache_key)
  const changedHistory = responsesRequest({ ...continuation, messages: [{ role: 'system', content: [text('Updated instruction')] }, ...continuation.messages.slice(1)] }, fixtureAccount.connectionId).request
  assert.equal(changedHistory.input.some(item => item.type === 'reasoning'), false)
})

test('keeps the compaction tool prefix and blocks unapproved title calls', () => {
  const main = responsesRequest(baseOptions, fixtureAccount.connectionId).request
  const options = { ...baseOptions, purpose: 'compaction', messages: [...baseOptions.messages, { role: 'user', content: [text('Summarize now')] }] }
  const compact = responsesRequest(options, fixtureAccount.connectionId).request
  assert.deepEqual(compact.input.slice(0, -1), main.input)
  assert.deepEqual(compact.tools, main.tools)
  assert.equal(compact.prompt_cache_key, main.prompt_cache_key)
  assert.equal(compact.tool_choice, 'none')
  assert.throws(() => responsesRequest({ ...baseOptions, purpose: 'session-title' }, fixtureAccount.connectionId), { code: 'PURPOSE_NOT_AUTHORIZED' })
})

test('uses supported reasoning summaries and keeps the latest request modes through compaction', async () => {
  const hostSearch = { name: 'web_search', description: 'Search from DSH', parameters: { type: 'object' } }
  const options = { ...baseOptions, tools: [...baseOptions.tools, hostSearch], reasoningEffort: 'high' }
  const features = { model: { reasoningSummary: true } }
  await collect(streamResponse({ account: fixtureAccount, options, features, fetcher: async (_url, { body }) => {
    const request = JSON.parse(body)
    assert.deepEqual(request.reasoning, { effort: 'high', summary: 'auto' })
    assert.equal(request.include, undefined)
    assert.deepEqual(request.tools.map(tool => tool.type), ['namespace'])
    assert.deepEqual(request.tools[0].tools.map(tool => tool.name), ['read_item', 'web_search'])
    return sse(completed([responseText('Done')]))
  } }))
  const noReasoning = responsesRequest({ ...options, reasoningEffort: 'none' }, fixtureAccount.connectionId, features)
  assert.deepEqual(noReasoning.request.reasoning, { effort: 'none' })
  assert.deepEqual(responsesRequest({ ...options, reasoningEffort: undefined }, fixtureAccount.connectionId, features).request.reasoning, { summary: 'auto' })
  assert.equal(responsesRequest({ ...options, reasoningEffort: undefined }, fixtureAccount.connectionId,
    { ...features, model: { ...features.model, reasoningDefaultEffort: 'none' } }).request.reasoning, undefined)
  const main = responsesRequest(options, fixtureAccount.connectionId, features)
  const compact = responsesRequest({ ...options, purpose: 'compaction', reasoningEffort: 'low' }, fixtureAccount.connectionId,
    { ...features, latestModes: main.modes }).request
  assert.deepEqual(compact.reasoning, main.request.reasoning)
  assert.deepEqual(compact.tools, main.request.tools)
  assert.equal(compact.prompt_cache_key, main.request.prompt_cache_key)
})

test('streams interleaved summary, text and tool deltas in response order before completion', async () => {
  let remote
  const body = new ReadableStream({ start(controller) { remote = controller } })
  const send = (...items) => remote.enqueue(new TextEncoder().encode(items.map(item => `data: ${JSON.stringify(item)}\n\n`).join('')))
  const make = (type, output_index, properties) => ({ type: `response.${type}`, output_index, ...properties })
  const reasoning = { type: 'reasoning', id: 'rs_1', summary: ['First', 'Second'].map(text => ({ type: 'summary_text', text })) }
  const message = { ...responseText('Answer'), id: 'msg_1' }
  const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'read_item', namespace: 'dsh', arguments: '{"id":"item"}' }
  const stream = streamResponse({ account: fixtureAccount, options: baseOptions, idleMs: 1_000,
    fetcher: async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }) })
  send(
    make('output_item.added', 0, { item: { type: 'reasoning', id: 'rs_1' } }),
    make('output_text.delta', 1, { item_id: 'msg_1', content_index: 0, delta: 'Answer' }),
    make('output_item.done', 1, { item: message }),
    make('output_item.added', 2, { item: { ...call, arguments: '' } }),
    make('function_call_arguments.delta', 2, { item_id: 'fc_1', delta: call.arguments }),
    make('reasoning_summary_text.delta', 0, { item_id: 'rs_1', summary_index: 1, delta: 'Second' }),
    make('reasoning_summary_text.delta', 0, { item_id: 'rs_1', summary_index: 0, delta: 'First' }),
  )
  assert.deepEqual((await stream.next()).value, { type: 'block-start', index: 0, blockType: 'reasoning' })
  assert.deepEqual((await stream.next()).value, { type: 'reasoning-delta', index: 0, text: 'First' })
  send(make('reasoning_summary_part.done', 0, { item_id: 'rs_1', summary_index: 0, part: reasoning.summary[0] }),
    make('output_item.done', 0, { item: reasoning }))
  assert.deepEqual((await stream.next()).value, { type: 'reasoning-delta', index: 0, text: '\nSecond' })
  assert.deepEqual((await stream.next()).value, { type: 'block-start', index: 1, blockType: 'text' })
  assert.deepEqual((await stream.next()).value, { type: 'text-delta', index: 1, text: 'Answer' })
  assert.deepEqual((await stream.next()).value, { type: 'block-start', index: 2, blockType: 'tool-call' })
  assert.deepEqual((await stream.next()).value, { type: 'tool-call-delta', index: 2, id: 'call_1', name: 'read_item', argumentsDelta: call.arguments })
  send(completed([reasoning, message, call]))
  const final = await collect(stream)
  assert.deepEqual(final.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block.type), ['reasoning', 'text', 'tool-call'])
  assert.equal(final.at(-1).reason.kind, 'tool-calls')
})

test('keeps visible output when the provider sends an unsupported auxiliary item', async () => {
  const auxiliary = { type: 'future_auxiliary' }
  const chunks = await collect(streamResponse({ account: fixtureAccount, options: baseOptions, fetcher: async () => sse(
    { type: 'response.output_item.done', output_index: 0, item: auxiliary },
    { type: 'response.output_text.delta', output_index: 1, content_index: 0, delta: 'Answer' },
    completed([auxiliary, responseText('Answer')]),
  ) }))
  assert.deepEqual(chunks.find(chunk => chunk.type === 'block-end').block, text('Answer'))
  assert.equal(chunks.at(-1).replayState, undefined)
})

test('rejects inconsistent or unsupported client calls before finishing the response', async () => {
  const call = { type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'read_item', arguments: '{"id":"a"}' }
  const changed = { ...call, arguments: '{"id":"b"}' }
  const origin = { type: 'response.output_item.added', output_index: 0, item: { ...call, arguments: '' } }
  const argumentsDone = { type: 'response.function_call_arguments.done', output_index: 0, item_id: call.id, arguments: call.arguments }
  for (const items of [[origin, argumentsDone, completed([changed])], [origin, completed([{ ...call, id: 'fc_2' }])]]) {
    await assert.rejects(collect(streamResponse({ account: fixtureAccount, options: baseOptions, fetcher: async () => sse(...items) })),
      { code: 'INVALID_STREAM' })
  }
  await assert.rejects(collect(streamResponse({ account: fixtureAccount, options: baseOptions, fetcher: async () => sse(
    completed([responseText('Answer'), { type: 'custom_tool_call', call_id: 'other' }, call]),
  ) })), { code: 'UNEXPECTED_TOOL_CALL' })
})

test('maps HTTP and streamed context overflow and distinguishes incomplete output', async () => {
  const overflow = { error: { code: 'context_length_exceeded', message: 'Too many tokens.' } }
  for (const response of [json(overflow, 400), sse({ type: 'response.failed', response: overflow })]) {
    await assert.rejects(collect(streamResponse({ account: fixtureAccount, options: baseOptions, fetcher: async () => response })),
      { code: 'CONTEXT_WINDOW_EXCEEDED' })
  }
  await assert.rejects(collect(streamResponse({ account: fixtureAccount, options: baseOptions, fetcher: async () => sse(
    { type: 'response.incomplete', response: { incomplete_details: { reason: 'max_output_tokens' } } },
  ) })), { code: 'RESPONSE_INCOMPLETE' })
  await assert.rejects(collect(streamResponse({ account: fixtureAccount, options: baseOptions, fetcher: async () => json({
    detail: 'Model configuration rejected Bearer example-secret',
  }, 400) })), { code: 'HTTP_400', message: 'Model configuration rejected [redacted]' })
  await assert.rejects(collect(streamResponse({ account: fixtureAccount, options: baseOptions,
    classifyContext: () => { throw new Error('admission detail is diagnostic only') },
    accounts: { access() { throw new Error('admission detail must not trigger refresh') } },
    fetcher: async () => json({ detail: 'token_expired' }, 401) })), { code: 'HTTP_401' })
  await assert.rejects(collect(streamResponse({ account: fixtureAccount, options: baseOptions,
    classifyContext: detail => detail.includes('maximum context length'),
    fetcher: async () => json({ error: { message: 'Request exceeds maximum context length' } }, 400) })),
  { code: 'CONTEXT_WINDOW_EXCEEDED' })
})

test('keeps truncated chat text and billed usage with the same session key and request prefix', async () => {
  const message = { ...responseText(''), id: 'msg_fixture', content: [] }
  const tool = { type: 'function_call', call_id: 'partial-call', id: 'fc_partial', name: 'read_item', namespace: 'dsh' }
  const partial = 'The answer starts'
  const final = partial + ' here.'
  const events = [
    { type: 'response.output_item.added', output_index: 0, item: message },
    { type: 'response.output_text.delta', output_index: 0, content_index: 0, item_id: message.id, delta: partial },
    { type: 'response.output_item.done', output_index: 0, item: { ...message, content: responseText(partial).content } },
    { type: 'response.output_item.added', output_index: 1, item: tool },
    { type: 'response.function_call_arguments.delta', output_index: 1, item_id: tool.id, delta: '{"id":' },
    { type: 'response.incomplete', response: { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' },
      output: [{ ...message, status: 'incomplete', content: responseText(final).content }, { ...tool, arguments: '{"id":' }],
      usage: { input_tokens: 25, output_tokens: 16, input_tokens_details: { cached_tokens: 4 } },
    } },
  ]
  let firstBody
  const chunks = await collect(streamResponse({ account: fixtureAccount, options: baseOptions, fetcher: async (_url, options) => {
    firstBody = JSON.parse(options.body)
    return sse(...events)
  } }))
  assert.deepEqual(chunks.filter(chunk => chunk.type === 'block-end').map(chunk => chunk.block), [text(final)])
  assert.equal(chunks.filter(chunk => chunk.type === 'text-delta').map(chunk => chunk.text).join(''), final)
  assert.ok(chunks.some(chunk => chunk.type === 'tool-call-delta'))
  assert.deepEqual(chunks.at(-2), { type: 'usage', usage: { inputTokens: 21, outputTokens: 16, cacheReadTokens: 4 } })
  assert.deepEqual(chunks.at(-1), { type: 'finish', reason: { kind: 'max-tokens' } })
  const next = responsesRequest({ ...baseOptions, messages: [...baseOptions.messages,
    { role: 'assistant', content: [text(final)] }, { role: 'user', content: [text('Continue.')] },
  ] }, fixtureAccount.connectionId).request
  assert.deepEqual(next.input.slice(0, firstBody.input.length), firstBody.input)
  assert.deepEqual(next.tools, firstBody.tools)
  assert.equal(next.prompt_cache_key, firstBody.prompt_cache_key)
  assert.equal(next.input.at(-2).content[0].text, final)
  assert.ok(!next.input.some(item => item.type === 'function_call'))
})

test('retains text deltas alone on a capped response and rejects inconsistent terminal text', async () => {
  const terminal = { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } }
  const delta = { type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: 'Saved prefix.' }
  const run = output => collect(streamResponse({ account: fixtureAccount, options: baseOptions, fetcher: async () => sse(
    delta, { type: 'response.incomplete', response: { ...terminal, output } },
  ) }))
  assert.deepEqual((await run([])).at(-2).block, text('Saved prefix.'))
  await assert.rejects(run([responseText('Different prefix.')]), { code: 'INVALID_STREAM' })
})

test('no-text truncation, capped title and compaction, and content filtering remain incomplete', async () => {
  const tool = { type: 'function_call', call_id: 'partial-call', name: 'read_item', arguments: '{' }
  for (const [options, reason, output, expectUsage] of [
    [baseOptions, 'max_output_tokens', [tool], true],
    [baseOptions, 'max_output_tokens', [{ type: 'reasoning', summary: [] }], true],
    [{ ...baseOptions, purpose: 'session-title' }, 'max_output_tokens', [responseText('Partial title')], false],
    [{ ...baseOptions, purpose: 'compaction' }, 'max_output_tokens', [responseText('Partial summary')], false],
    [baseOptions, 'content_filter', [responseText('Uncommitted text')], false],
  ]) {
    const chunks = []
    const run = async () => {
      for await (const chunk of streamResponse({ account: fixtureAccount, options, features: { settings: { automaticTitles: true } },
        fetcher: async () => sse({ type: 'response.incomplete', response: { status: 'incomplete',
          incomplete_details: { reason }, output, usage: { input_tokens: 3, output_tokens: 16 } } }),
      })) chunks.push(chunk)
    }
    await assert.rejects(run(), { code: 'RESPONSE_INCOMPLETE' })
    assert.deepEqual(chunks.map(chunk => chunk.type), expectUsage ? ['usage'] : [])
  }
})

test('streams Responses events when a proxy changes or omits the media type', async () => {
  const encoder = new TextEncoder()
  const message = '合成回复'
  const payload = encoder.encode(`\uFEFF: keepalive\revent: response.completed\rdata: ${JSON.stringify(completed([responseText(message)]))}\r\r`)
  for (const mediaType of [undefined, 'text/plain', 'application/octet-stream', 'application/json']) {
    const body = new ReadableStream({ start(controller) {
      for (const byte of payload) controller.enqueue(Uint8Array.of(byte))
      controller.close()
    } })
    const headers = mediaType ? { 'content-type': mediaType } : {}
    const chunks = await collect(streamResponse({ account: fixtureAccount, options: baseOptions,
      fetcher: async () => new Response(body, { headers }) }))
    assert.equal(chunks.find(chunk => chunk.type === 'block-end').block.text, message)
    assert.equal(chunks.at(-1).reason.kind, 'stop')
  }
})

test('diagnoses unexpected 2xx bodies without reflecting message or credential values', async () => {
  const privateContent = '私人消息和凭据 private_bearer_value'
  const rows = [
    { response: Response.json({ error: { code: 'subscription_sharing_usage_limit_exceeded', message: privateContent, param: 'privateField' } }),
      code: 'subscription_sharing_usage_limit_exceeded', shape: /JSON error envelope/ },
    { response: Response.json({ error: { code: 'privateValue', message: privateContent } }, { headers: { 'x-request-id': 'req_fixture' } }),
      code: 'RESPONSE_FAILED', shape: /JSON error envelope/, requestId: 'req_fixture' },
    { response: Response.json({ object: 'response', status: 'completed', output: [responseText(privateContent)] }),
      code: 'RESPONSE_STREAM_REQUIRED', shape: /completed Responses JSON/ },
    { response: new Response('<html>' + privateContent, { headers: { 'content-type': 'text/html; charset=utf-8' } }),
      code: 'INVALID_STREAM', shape: /content-type=text\/html.*body=markup/ },
    { response: new Response('data: ' + privateContent + '\n\n', { headers: { 'content-type': 'text/event-stream' } }),
      code: 'INVALID_STREAM', shape: /SSE with malformed event JSON/ },
    { response: new Response(null, { status: 204 }),
      code: 'INVALID_STREAM', shape: /HTTP 204.*content-type=missing.*body=empty/ },
  ]
  for (const { response, code, shape, requestId } of rows) {
    await assert.rejects(collect(streamResponse({ account: fixtureAccount, options: baseOptions,
      fetcher: async () => response })), error => {
      assert.equal(error.code, code)
      assert.equal(error.status, response.status)
      assert.equal(error.requestId, requestId)
      assert.match(error.diagnostic, shape)
      assert.ok(error.message.includes(error.diagnostic))
      assert.doesNotMatch(error.message, /私人消息|private_bearer_value|privateField|privateValue/)
      return true
    })
  }
})

test('commits finished tool and reasoning items when SIWC sends an empty terminal output', async () => {
  const reasoning = { type: 'reasoning', id: 'rs_fixture', summary: [], encrypted_content: 'opaque-fixture' }
  const call = { type: 'function_call', id: 'fc_fixture', call_id: 'call_fixture', name: 'read_item', namespace: 'dsh', arguments: '{"id":"item"}' }
  const done = (index, item) => ({ type: 'response.output_item.done', output_index: index, item })
  const events = [
    { type: 'response.created', response: { id: 'resp_fixture', status: 'in_progress', output: [] } },
    done(1, call),
    done(0, reasoning),
  ]
  const result = source => collect(streamResponse({ account: fixtureAccount, options: baseOptions, fetcher: async () => sse(...source) }))
  for (const output of [[], undefined]) {
    const chunks = await result([...events, { type: 'response.completed', response: { id: 'resp_fixture', status: 'completed', output } }])
    assert.equal(chunks.at(-1).reason.kind, 'tool-calls')
    assert.deepEqual(chunks.at(-1).replayState.response.items, [reasoning, call])
    assert.equal(chunks.find(chunk => chunk.type === 'block-end').block.id, call.call_id)
  }
  await assert.rejects(result([...events.slice(0, 2), completed([])]), { code: 'INVALID_STREAM' })
  await assert.rejects(result([...events, completed([reasoning])]), { code: 'INVALID_STREAM' })
  await assert.rejects(result(events), { code: 'STREAM_INTERRUPTED' })
  await assert.rejects(result([...events, { type: 'response.completed', response: { id: 'resp_other', output: [] } }]), { code: 'INVALID_STREAM' })
})

test('bounds stalled transport and releases a stalled SSE reader', async () => {
  await assert.rejects(collect(streamResponse({ account: fixtureAccount, options: baseOptions, idleMs: 15,
    fetcher: () => new Promise(() => {}) })), { code: 'STREAM_IDLE_TIMEOUT' })
  let cancelled = 0
  const body = new ReadableStream({ cancel() { cancelled++ } })
  await assert.rejects(collect(streamResponse({ account: fixtureAccount, options: baseOptions, idleMs: 15,
    fetcher: async () => new Response(body, { headers: { 'content-type': 'text/event-stream' } }) })), { code: 'STREAM_IDLE_TIMEOUT' })
  assert.equal(cancelled, 1)
  assert.equal(body.locked, false)
  const plainBody = new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('Plain gateway response')) },
    cancel() { cancelled++ },
  })
  await assert.rejects(collect(streamResponse({ account: fixtureAccount, options: baseOptions,
    fetcher: async () => new Response(plainBody, { headers: { 'content-type': 'text/plain' } }) })), { code: 'INVALID_STREAM' })
  assert.equal(cancelled, 2)
})

test('only retries once for an initial expired access token', async () => {
  const calls = []
  let refresh = 0
  const accounts = { async access(account, _signal, previous) {
    refresh++
    assert.equal(account, fixtureAccount)
    assert.equal(previous, 'response-access')
    return { ...account, tokens: { access: 'refreshed' } }
  } }
  const fetcher = async (_endpoint, { body, headers }) => {
    calls.push({ body, sessionId: headers.session_id, authorization: headers.authorization })
    return json({ error: { code: 'token_expired' } }, 401)
  }
  await assert.rejects(collect(streamResponse({ accounts, account: fixtureAccount, options: baseOptions, fetcher })), { code: 'token_expired' })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].sessionId, JSON.parse(calls[0].body).prompt_cache_key)
  assert.equal(calls[0].authorization, 'Bearer response-access')
  assert.deepEqual(calls[1], { ...calls[0], authorization: 'Bearer refreshed' })
  assert.equal(refresh, 1)
  await assert.rejects(collect(streamResponse({ accounts, account: fixtureAccount, options: baseOptions,
    fetcher: async () => sse({ type: 'response.failed', response: { error: { code: 'subscription_sharing_usage_limit_exceeded' } } }) })), { code: 'subscription_sharing_usage_limit_exceeded' })
  assert.equal(refresh, 1)
})

test('rejects interrupted streams and inconsistent usage', async () => {
  await assert.rejects(collect(streamResponse({ account: fixtureAccount, options: baseOptions,
    fetcher: async () => sse({ type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: 'partial' }) })), { code: 'STREAM_INTERRUPTED' })
  assert.equal(tokenUsage({ input_tokens: 1, output_tokens: 2, input_tokens_details: { cached_tokens: 3 } }), undefined)
})
