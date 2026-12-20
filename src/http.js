export const resource = 'https://api.openai.com/v1'
export const issuer = 'https://auth.openai.com'

export class SiwcError extends Error {
  constructor(code, message, { status, requestId, offloadImages, diagnostic } = {}) {
    super(message)
    this.name = 'SiwcError'
    this.code = code
    this.status = status
    this.requestId = requestId
    this.offloadImages = offloadImages
    this.diagnostic = diagnostic
  }
}

function identifier(value) {
  return typeof value === 'string' && /^[a-z0-9_.:-]{1,120}$/i.test(value) ? value : undefined
}

const providerMessages = {
  subscription_sharing_usage_limit_exceeded: 'The ChatGPT plan reached a usage limit. Check ChatGPT Settings → Usage.',
  subscription_sharing_usage_unavailable: 'ChatGPT could not check the plan usage right now. Try again later.',
  subscription_sharing_user_not_eligible: 'This account or workspace cannot use its ChatGPT plan here.',
  subscription_sharing_invalid_user: 'ChatGPT could not validate this plan session. Reconnect from ChatGPT plan settings.',
  subscription_sharing_unsupported_capability: 'The selected ChatGPT model, account, or workspace refused a capability.',
  subscription_sharing_route_not_supported: 'ChatGPT plan requests are unavailable through this route.',
  subscription_sharing_user_unavailable: 'ChatGPT could not check this account or workspace. Try again later.',
  chatpass_v2_scope_not_authorized: 'ChatGPT did not authorize the requested plan operation.',
  chatpass_v2_invalid_authorization_context: 'ChatGPT could not validate the plan authorization.',
}
const contextOverflowCodes = new Set(['context_length_exceeded', 'context_window_exceeded', 'maximum_context_length_exceeded'])
const streamErrorCodes = new Set([
  'invalid_request_error', 'invalid_value', 'unsupported_value', 'unknown_parameter',
  'invalid_encrypted_content', 'rate_limit_exceeded', 'server_error', 'content_filter',
])
const streamErrorParam = /^(?:include|input|model|reasoning|reasoning\.effort|reasoning\.summary|service_tier|store|stream|tool_choice|tools)(?:\[\d{1,5}\])?$/

function safeDetail(detail) {
  if (typeof detail !== 'string') return
  return detail.slice(0, 800)
    .replace(/\bBearer\s+\S+|https?:\/\/[^\s<>]+|[\w.+-]+@[\w.-]+\.[a-z]{2,}/gi, '[redacted]')
    .replace(/\b(?:sk|sess|oaiapp)[-_][\w.-]+|\b[\w-]{20,}\.[\w-]{12,}\.[\w-]{12,}\b|\b[\w-]{48,}\b/gi, '[redacted]')
    .replace(/"[^"\r\n]*"|`[^`\r\n]*`|'[^'\r\n]+'/g, '[redacted]')
    .replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/g, ' ')
    .replace(/\s+/g, ' ').trim().slice(0, 240) || undefined
}

function providerFailure(body, requestId, status, classifyContext) {
  const error = body?.error ?? (body?.code !== undefined ? body : undefined)
  const candidate = identifier(typeof error === 'string' ? error : error?.code ?? error?.type)
  const rawCode = candidate && (status !== undefined ? safeDetail(candidate) === candidate
    : Object.hasOwn(providerMessages, candidate) || contextOverflowCodes.has(candidate) || streamErrorCodes.has(candidate)) ? candidate : undefined
  const structuredMessage = typeof error?.message === 'string' ? error.message.slice(0, 800) : undefined
  const quota = rawCode === 'subscription_sharing_usage_limit_exceeded'
  const overflow = !quota && status !== 429 && (contextOverflowCodes.has(rawCode) || (structuredMessage && classifyContext?.([
    rawCode, identifier(error.type), structuredMessage,
  ].filter(Boolean).join(' '))))
  const code = overflow ? 'CONTEXT_WINDOW_EXCEEDED' : rawCode
  const param = typeof error?.param === 'string' && (status === undefined ? streamErrorParam : /^[a-z0-9_.\[\]-]{1,100}$/i).test(error.param)
    ? error.param : undefined
  const fallback = status === undefined
    ? `OpenAI did not complete the response (${rawCode ?? 'unknown error'}).`
    : `OpenAI rejected the request (HTTP ${status}).`
  const detail = status === undefined ? undefined : safeDetail(structuredMessage ?? body?.error_description ??
    (typeof body?.detail === 'string' ? body.detail : body?.detail?.message))
  const description = overflow ? 'OpenAI reported that the request exceeded the model context window.'
    : Object.hasOwn(providerMessages, code) ? providerMessages[code] : detail
  const message = status === 429 && !quota && description ? `${fallback} ${description}` : description ?? fallback
  return new SiwcError(code ?? (status === undefined ? 'RESPONSE_FAILED' : `HTTP_${status}`),
    param ? `${message} Check field ${param}.` : message, { status, requestId: identifier(requestId) })
}

export function isExpiredAccess(error) {
  return error?.status === 401 && ['invalid_token', 'token_expired', 'access_token_expired'].includes(error.code)
}

export function isCatalogUnauthorized(error) {
  return isExpiredAccess(error) || (error?.status === 401 && ['HTTP_401', 'unauthorized'].includes(error.code))
}

export async function responseError(response, classifyContext) {
  const body = await response.json().catch(() => undefined)
  return providerFailure(body, response.headers.get('x-request-id'), response.status, classifyContext)
}

export async function jsonRequest(fetcher, endpoint, options = {}) {
  const deadline = AbortSignal.timeout(15_000)
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline
  const response = await fetcher(endpoint, { ...options, signal, redirect: 'error' })
  if (!response.ok) throw await responseError(response)
  const body = await response.text()
  try {
    return JSON.parse(body)
  } catch {
    throw new SiwcError('INVALID_RESPONSE', 'OpenAI returned invalid JSON.')
  }
}

export function failFromEvent(response, requestId, classifyContext) {
  return providerFailure(response, requestId, undefined, classifyContext)
}

export function incompleteResponse(response, requestId) {
  const candidate = response?.incomplete_details?.reason
  const reason = ['max_output_tokens', 'content_filter'].includes(candidate) ? candidate : undefined
  return new SiwcError('RESPONSE_INCOMPLETE', reason ? `OpenAI did not complete the response (${reason}).`
    : 'OpenAI did not complete the response.', { requestId: identifier(requestId) })
}
