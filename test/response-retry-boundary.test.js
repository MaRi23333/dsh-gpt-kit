import assert from 'node:assert/strict'
import test from 'node:test'
import { streamResponse } from '../src/responses.js'

const account = { connectionId: 'fixture-connection', tokens: { access: 'fixture-access' } }
const options = { model: 'fixture-model', messages: [], sessionId: 'fixture-session' }

async function consume(fetcher, accounts, classifyContext) {
  for await (const _ of streamResponse({ account, options, fetcher, accounts, classifyContext })) {
    // Drain the adapter stream so transport and response errors can surface.
  }
}

test('classifies interrupted request and stream transport without retrying unrelated fetch errors', async () => {
  const socketError = new TypeError('fetch failed', { cause: Object.assign(new Error('socket ended'), { code: 'UND_ERR_SOCKET' }) })
  await assert.rejects(consume(() => { throw socketError }), { code: 'CHATGPT_REQUEST_FAILED' })
  await assert.rejects(consume(() => new Response(new ReadableStream({
    start(controller) { controller.error(socketError) },
  }), { headers: { 'content-type': 'text/event-stream' } })), { code: 'STREAM_INTERRUPTED' })
  const certificateError = new TypeError('fetch failed', { cause: Object.assign(new Error('invalid certificate'), { code: 'CERT_HAS_EXPIRED' }) })
  await assert.rejects(consume(() => { throw certificateError }), error => error === certificateError)
})

test('ordinary HTTP 429 keeps the status visible with or without provider details', async () => {
  await assert.rejects(consume(() => Response.json({}, { status: 429 })), {
    code: 'HTTP_429', status: 429, message: /HTTP 429/,
  })
  await assert.rejects(consume(() => Response.json({ detail: 'Wait before sending another request.' }, { status: 429 })), {
    code: 'HTTP_429', status: 429, message: /HTTP 429.*Wait before sending another request/,
  })
  await assert.rejects(consume(() => Response.json({ error: { code: 'rate_limit_exceeded', message: 'Slow down.' } }, { status: 429 }),
    undefined, () => true), { code: 'rate_limit_exceeded', status: 429, message: /HTTP 429.*Slow down/ })
})

test('the explicit subscription limit survives HTTP and SSE error translation', async () => {
  const code = 'subscription_sharing_usage_limit_exceeded'
  const failure = { code, message: 'The service reported a usage limit.' }
  const quotaMessage = /ChatGPT plan reached a usage limit/
  await assert.rejects(consume(() => Response.json({ error: failure }, { status: 429 }), undefined, () => true),
    { code, status: 429, message: quotaMessage })
  const event = { type: 'response.failed', response: { error: failure } }
  await assert.rejects(consume(() => new Response(`data: ${JSON.stringify(event)}\n\n`,
    { headers: { 'content-type': 'text/event-stream' } }), undefined, () => true), { code, message: quotaMessage })
})

test('OAuth refresh throttling still passes through the response stream', async () => {
  const refreshFailure = Object.assign(new Error('fixture OAuth throttled'), { code: 'HTTP_429', status: 429 })
  await assert.rejects(consume(() => Response.json({ error: { code: 'invalid_token' } }, { status: 401 }), {
    access() { throw refreshFailure },
  }), error => error === refreshFailure)
})
