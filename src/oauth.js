import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto'
import { createServer } from 'node:http'
import { setTimeout as delay } from 'node:timers/promises'
import { issuer, jsonRequest, resource, SiwcError } from './http.js'

export const planScope = 'chatgpt.tokens.use.direct'
export const applicationName = 'DSH Plan Connect'
export const authorizationStartPath = '/auth/start'
const scopes = `openid profile email offline_access resource.invoke ${planScope}`
const callbackPath = '/auth/callback'
const initialClientId = 'dynamic_agent_client'
const endpoint = `${issuer}/api/accounts/oauth/token`
const discovery = `${issuer}/.well-known/openid-configuration`
const clockSkewSeconds = 60
const terminalRefreshCodes = new Set([
  'invalid_grant', 'invalid_refresh_token', 'token_expired', 'refresh_token_expired',
  'refresh_token_invalidated', 'refresh_token_reused',
])

export function createAuthorization(redirectUri, hostId, clientId, requestConsent = false, idTokenHint) {
  const callback = new URL(redirectUri)
  if (callback.protocol !== 'http:' || callback.hostname !== '127.0.0.1' || !callback.port ||
      callback.pathname !== callbackPath || callback.search || callback.hash || callback.username || callback.password) {
    throw new SiwcError('INVALID_CALLBACK', 'The callback must use the local ChatGPT authorization listener.')
  }
  const state = randomBytes(32).toString('base64url')
  const nonce = randomBytes(32).toString('base64url')
  const verifier = randomBytes(32).toString('base64url')
  const url = new URL(`${issuer}/api/accounts/authorize`)
  url.search = new URLSearchParams({
    client_id: clientId ?? initialClientId,
    ext_agent_host_id: hostId,
    ...(clientId ? {} : { agent_name_hint: applicationName }),
    ...(clientId && requestConsent ? { prompt: 'consent' } : {}),
    ...(clientId && idTokenHint ? { id_token_hint: idTokenHint } : {}),
    response_type: 'code', redirect_uri: redirectUri, resource, scope: scopes, state, nonce,
    code_challenge_method: 'S256', code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  }).toString()
  return { url: url.href, redirectUri, state, nonce, verifier, clientId }
}

export function readCallback(attempt, redirect) {
  const url = new URL(redirect)
  const expected = new URL(attempt.redirectUri)
  if (url.origin !== expected.origin || url.pathname !== expected.pathname ||
      url.searchParams.getAll('state').length !== 1 || url.searchParams.get('state') !== attempt.state) {
    throw new SiwcError('INVALID_CALLBACK', 'The browser response does not match this authorization attempt.')
  }
  const error = url.searchParams.get('error')
  if (error === 'access_denied') throw new SiwcError('AUTHORIZATION_DECLINED', 'ChatGPT authorization was declined.')
  if (error !== null) throw new SiwcError('AUTHORIZATION_FAILED', 'ChatGPT authorization did not complete.')
  const code = url.searchParams.get('code')
  const returnedClientId = url.searchParams.get('client_id')
  const clientId = returnedClientId ?? attempt.clientId
  if (!code || url.searchParams.getAll('code').length !== 1 || url.searchParams.getAll('client_id').length > 1 ||
      !clientId || clientId === initialClientId || (attempt.clientId && clientId !== attempt.clientId)) {
    throw new SiwcError('INVALID_CALLBACK', 'OpenAI did not return the expected authorization registration.')
  }
  return { code, clientId }
}

function officialMetadataEndpoint(value) {
  let url
  try { url = new URL(value) } catch { /* Leave an invalid metadata URL unset. */ }
  if (!url || url.origin !== issuer || url.username || url.password || url.hash) {
    throw new SiwcError('INVALID_OIDC_METADATA', 'OpenAI returned an unexpected identity service endpoint.')
  }
  return url.href
}

async function getIdentityMetadata(fetcher, signal) {
  const metadata = await jsonRequest(fetcher, discovery, { signal })
  if (metadata?.issuer !== issuer) throw new SiwcError('INVALID_OIDC_METADATA', 'OpenAI returned an unexpected identity issuer.')
  return metadata
}

function invalidIdentity() {
  return new SiwcError('INVALID_ID_TOKEN', 'Could not verify the ChatGPT account identity.')
}

export async function verifyIdentity(token, clientId, nonce, fetcher, signal, now = Date.now()) {
  let parts, header, claims
  try {
    parts = token.split('.')
    if (parts.length !== 3 || parts.some(part => !/^[A-Za-z0-9_-]+$/.test(part))) throw invalidIdentity()
    header = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'))
    claims = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  } catch {
    throw invalidIdentity()
  }
  if (header?.alg !== 'RS256' || typeof header.kid !== 'string' || header.crit !== undefined) throw invalidIdentity()
  const metadata = await getIdentityMetadata(fetcher, signal)
  const jwks = await jsonRequest(fetcher, officialMetadataEndpoint(metadata.jwks_uri), { signal })
  const candidates = Array.isArray(jwks?.keys) ? jwks.keys.filter(key =>
    key?.kid === header.kid && key.kty === 'RSA' && (!key.use || key.use === 'sig') && (!key.alg || key.alg === 'RS256')) : []
  if (candidates.length !== 1) throw invalidIdentity()
  let valid = false
  try {
    const key = createPublicKey({ key: candidates[0], format: 'jwk' })
    valid = verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'))
  } catch { /* Reject a malformed public key or signature. */ }
  const audience = Array.isArray(claims?.aud) ? claims.aud : [claims?.aud]
  const nowSeconds = now / 1000
  if (!valid || claims?.iss !== issuer || !audience.includes(clientId) || audience.some(item => typeof item !== 'string') ||
      ((audience.length > 1 || claims.azp !== undefined) && claims.azp !== clientId) ||
      !Number.isFinite(claims.exp) || claims.exp <= nowSeconds - clockSkewSeconds ||
      (claims.nbf !== undefined && (!Number.isFinite(claims.nbf) || claims.nbf > nowSeconds + clockSkewSeconds)) ||
      claims.nonce !== nonce || typeof claims.sub !== 'string' || !claims.sub.trim()) throw invalidIdentity()
  return { subject: claims.sub, ...(typeof claims.email === 'string' ? { email: claims.email } : {}) }
}

function tokenSet(payload, previous, now) {
  const granted = typeof payload?.scope === 'string' ? payload.scope.split(/\s+/).filter(Boolean) : previous?.scopes ?? []
  if (!granted.includes(planScope) || !granted.includes('resource.invoke')) return undefined
  const { access_token: access, refresh_token: refresh, token_type: type, expires_in: expiresIn } = payload ?? {}
  const expiresAt = now + expiresIn * 1000
  if ((type !== undefined && (typeof type !== 'string' || type.toLowerCase() !== 'bearer')) ||
      typeof access !== 'string' || !access ||
      typeof refresh !== 'string' || !refresh || refresh === previous?.refresh ||
      !Number.isFinite(expiresIn) || expiresIn <= 0 || !Number.isFinite(expiresAt)) {
    throw new SiwcError('INVALID_TOKEN_RESPONSE', 'OpenAI did not return a usable ChatGPT plan session.')
  }
  return { access, refresh, expiresAt, scopes: granted }
}

function postToken(fetcher, form, signal) {
  return jsonRequest(fetcher, endpoint, { method: 'POST', body: new URLSearchParams(form), signal })
}

export async function exchangeAuthorization(attempt, result, { fetcher = fetch, signal, now = Date.now() } = {}) {
  const payload = await postToken(fetcher, {
    grant_type: 'authorization_code', client_id: result.clientId, code: result.code,
    code_verifier: attempt.verifier, redirect_uri: attempt.redirectUri, resource,
  }, signal)
  const identity = await verifyIdentity(payload?.id_token, result.clientId, attempt.nonce, fetcher, signal, now)
  return { ...identity, clientId: result.clientId, idToken: payload.id_token, tokens: tokenSet(payload, undefined, now) }
}

export async function refreshAuthorization(account, { fetcher = fetch, signal, now = Date.now() } = {}) {
  const payload = await postToken(fetcher, {
    grant_type: 'refresh_token', client_id: account.clientId, refresh_token: account.tokens.refresh, resource,
  }, signal)
  return tokenSet(payload, account.tokens, now)
}

export function isTerminalRefreshError(error) {
  if (!(error instanceof SiwcError)) return false
  if (error.status === undefined) {
    // A successful exchange without a usable replacement cannot be retried with the old token.
    return ['INVALID_RESPONSE', 'INVALID_TOKEN_RESPONSE'].includes(error.code)
  }
  return error.status >= 400 && error.status < 500 && terminalRefreshCodes.has(error.code)
}

async function revokeOnce(account, fetcher, signal) {
  const metadata = await getIdentityMetadata(fetcher, signal)
  const deadline = AbortSignal.timeout(15_000)
  const response = await fetcher(officialMetadataEndpoint(metadata.revocation_endpoint), {
    method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    body: new URLSearchParams({ token: account.tokens.refresh, token_type_hint: 'refresh_token', client_id: account.clientId }),
  })
  if (!response.ok) throw new SiwcError('REVOCATION_FAILED', 'OpenAI did not confirm remote sign-out.', { status: response.status })
}

export async function revokeAuthorization(account, { fetcher = fetch, signal } = {}) {
  if (!account.tokens) return
  try {
    await revokeOnce(account, fetcher, signal)
  } catch (error) {
    signal?.throwIfAborted()
    if (!(error instanceof TypeError) && error.name !== 'TimeoutError' && !(error.status >= 500)) throw error
    await delay(500, undefined, { signal })
    await revokeOnce(account, fetcher, signal)
  }
}

async function receiveCode({ hostId, clientId, idTokenHint, requestConsent, displayUrl, signal }) {
  signal.throwIfAborted()
  const server = createServer()
  try {
    await new Promise((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve() })
    })
    const redirectUri = `http://127.0.0.1:${server.address().port}${callbackPath}`
    const attempt = createAuthorization(redirectUri, hostId, clientId, requestConsent, idTokenHint)
    // Keep the retained ID token out of the settings response and copied link.
    const start = clientId && idTokenHint ? new URL(authorizationStartPath, redirectUri) : null
    start?.searchParams.set('state', attempt.state)
    const callback = new Promise((resolve, reject) => {
      server.on('error', reject)
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      server.on('request', (request, response) => {
        response.setHeader('Cache-Control', 'no-store')
        response.setHeader('Content-Type', 'text/plain; charset=utf-8')
        response.setHeader('Referrer-Policy', 'no-referrer')
        try {
          const target = new URL(request.url ?? '/', redirectUri)
          const local = new URL(redirectUri)
          if (request.method !== 'GET' || request.headers.host !== local.host || target.origin !== local.origin) {
            response.writeHead(404).end('Not found.')
            return
          }
          if (start && target.href === start.href) {
            response.writeHead(302, { Location: attempt.url }).end()
            return
          }
          if (target.pathname !== callbackPath) {
            response.writeHead(404).end('Not found.')
            return
          }
          const completed = readCallback(attempt, target.href)
          response.end('Authorization received. Return to DeepSeek Harness to see the result.', () => resolve(completed))
        } catch (error) {
          response.writeHead(400).end('Authorization did not complete. Return to DeepSeek Harness.', () => {
            if (['AUTHORIZATION_DECLINED', 'AUTHORIZATION_FAILED'].includes(error.code)) reject(error)
          })
        }
      })
      if (signal.aborted) reject(signal.reason)
      else displayUrl(start?.href ?? attempt.url)
    })
    return { attempt, result: await callback }
  } finally {
    server.close()
    server.closeAllConnections()
  }
}

export async function authorizeInBrowser({ hostId, clientId, idTokenHint, requestConsent, displayUrl, signal, fetcher = fetch }) {
  const lifetime = AbortSignal.timeout(180_000)
  const combined = signal ? AbortSignal.any([signal, lifetime]) : lifetime
  const options = { hostId, clientId, idTokenHint, requestConsent, displayUrl, signal: combined }
  const first = await receiveCode(options)
  try {
    return await exchangeAuthorization(first.attempt, first.result, { fetcher, signal: combined })
  } catch (error) {
    if (error.code !== 'invalid_grant') throw error
    const retry = await receiveCode({ ...options, clientId: first.result.clientId })
    return exchangeAuthorization(retry.attempt, retry.result, { fetcher, signal: combined })
  }
}
