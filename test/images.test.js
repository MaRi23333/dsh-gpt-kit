import assert from 'node:assert/strict'
import test from 'node:test'
import { streamResponse } from '../src/responses.js'

const red = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'
const blue = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC'
const blobs = new Map([['red-attachment', red], ['blue-attachment', blue]])
const account = { connectionId: 'fixture-connection', tokens: { access: 'fixture-access' } }

function image(color) {
  const attachmentId = `${color}-attachment`
  return { type: 'image', attachment: { attachmentId, mediaType: 'image/png', bytes: Buffer.from(blobs.get(attachmentId), 'base64').length, width: 1, height: 1 } }
}

function expectedImage(encoded) {
  return { type: 'input_image', image_url: `data:image/png;base64,${encoded}`, detail: 'auto' }
}

function fixtureStore(reads) {
  return {
    async readImageRequest(ref, target) {
      const attachmentId = ref.attachmentId ?? ref.id
      reads.push(attachmentId)
      assert.deepEqual(target, { width: 2048, height: 2048, maxBytes: 2 * 1024 * 1024 })
      return { mediaType: ref.mediaType, data: Buffer.from(blobs.get(attachmentId), 'base64') }
    },
  }
}

async function captureRequest(messages, attachments) {
  let request
  const stream = streamResponse({
    account,
    options: { model: 'fixture-model', sessionId: 'fixture-session', messages },
    features: { model: { inputModalities: ['text', 'image'] }, attachments },
    async fetcher(_endpoint, { body }) {
      request = JSON.parse(body)
      const output = [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Seen.' }] }]
      const event = { type: 'response.completed', response: { output } }
      return new Response(`data: ${JSON.stringify(event)}\n\n`, { headers: { 'content-type': 'text/event-stream' } })
    },
  })
  for await (const _chunk of stream) { /* Capture the upstream request with a complete synthetic response. */ }
  assert.ok(request)
  return request
}

test('serializes different rc.5 attachments in order and reuses a repeated reference', async () => {
  const reads = []
  const request = await captureRequest([{ role: 'user', content: [image('red'), image('blue'), image('red')] }], fixtureStore(reads))
  assert.deepEqual(request.input[0].content, [expectedImage(red), expectedImage(blue), expectedImage(red)])
  assert.deepEqual(reads, ['red-attachment', 'blue-attachment'])
})

test('keeps images distinct across turns and preserves the unchanged request prefix', async () => {
  const reads = []
  const attachments = fixtureStore(reads)
  const earlier = { role: 'user', content: [image('red')] }
  const first = await captureRequest([earlier], attachments)
  const next = await captureRequest([
    earlier,
    { role: 'assistant', content: [{ type: 'text', text: 'Seen.' }] },
    { role: 'user', content: [image('blue')] },
  ], attachments)
  assert.deepEqual(first.input[0].content, [expectedImage(red)])
  assert.deepEqual(next.input.slice(0, first.input.length), first.input)
  assert.deepEqual(next.input.at(-1).content, [expectedImage(blue)])
  assert.equal(next.prompt_cache_key, first.prompt_cache_key)
  assert.deepEqual(reads, ['red-attachment', 'red-attachment', 'blue-attachment'])
})

test('does not reuse a projection when an attachment has no canonical identity', async () => {
  const reads = []
  const noIdentity = color => {
    const { attachmentId, ...metadata } = image(color).attachment
    return { type: 'image', attachment: { ...metadata, id: attachmentId } }
  }
  const request = await captureRequest([{ role: 'user', content: [noIdentity('red'), noIdentity('red'), noIdentity('blue')] }], fixtureStore(reads))
  assert.deepEqual(request.input[0].content, [expectedImage(red), expectedImage(red), expectedImage(blue)])
  assert.deepEqual(reads, ['red-attachment', 'red-attachment', 'blue-attachment'])
})

test('renders an offloaded attachment as stable text without consulting its local path', async () => {
  const reads = []
  let pathLookups = 0
  const attachments = {
    ...fixtureStore(reads),
    imageHostPath() {
      pathLookups++
      return 'C:\\dsh-test-fixtures\\attachments\\red.png'
    },
  }
  const earlier = { role: 'user', content: [{ ...image('red'), offloaded: true }] }
  const first = await captureRequest([earlier], attachments)
  const next = await captureRequest([earlier, { role: 'user', content: [image('blue')] }], attachments)
  assert.deepEqual(first.input[0].content, [{ type: 'input_text', text: '[Attached image retained as a local file]' }])
  assert.deepEqual(next.input[0], first.input[0])
  assert.deepEqual(next.input[1].content, [expectedImage(blue)])
  assert.equal(pathLookups, 0)
  assert.deepEqual(reads, ['blue-attachment'])
})
