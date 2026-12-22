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

const imageTarget = {
  width: 2048,
  height: 2048,
  maxImageBytes: 2 * 1024 * 1024,
  imageTargetBytes: 2 * 1024 * 1024,
  maxBytes: 2 * 1024 * 1024,
}

function fixtureStore(reads) {
  return {
    async readImageRequest(ref, target) {
      const attachmentId = ref.attachmentId ?? ref.id
      reads.push(attachmentId)
      assert.deepEqual(target, imageTarget)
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

test('satisfies the DSH 0.3 strict readImageRequest target contract while allowing legacy maxBytes', async () => {
  const reads = []
  const strictStore = {
    async readImageRequest(ref, target) {
      for (const field of ['width', 'height', 'maxImageBytes', 'imageTargetBytes']) {
        if (!Number.isSafeInteger(target[field]) || target[field] <= 0) {
          const error = new Error(`Image request ${field} must be a positive integer.`)
          error.code = 'INVALID_ATTACHMENT_REF'
          throw error
        }
      }
      if (target.imageTargetBytes > target.maxImageBytes) {
        const error = new Error('Image request imageTargetBytes must not exceed maxImageBytes.')
        error.code = 'INVALID_ATTACHMENT_REF'
        throw error
      }
      return fixtureStore(reads).readImageRequest(ref, target)
    },
  }
  const request = await captureRequest([{ role: 'user', content: [image('red')] }], strictStore)
  assert.deepEqual(request.input[0].content, [expectedImage(red)])
  assert.deepEqual(reads, ['red-attachment'])
  assert.equal(imageTarget.imageTargetBytes, imageTarget.maxImageBytes)
})

test('satisfies the DSH 0.2 legacy readImageRequest contract without reading 0.3 target fields', async () => {
  const reads = []
  const legacyStore = {
    async readImageRequest(ref, target) {
      const guarded = new Proxy(target, {
        get(value, field) {
          if (field === 'maxImageBytes' || field === 'imageTargetBytes') {
            throw new Error(`Legacy host must not read ${String(field)}`)
          }
          return value[field]
        },
      })
      for (const field of ['width', 'height', 'maxBytes']) {
        if (!Number.isSafeInteger(guarded[field]) || guarded[field] <= 0) {
          const error = new Error(`Image request ${field} must be a positive integer.`)
          error.code = 'INVALID_ATTACHMENT_REF'
          throw error
        }
      }
      assert.equal(guarded.width, 2048)
      assert.equal(guarded.height, 2048)
      assert.equal(guarded.maxBytes, 2 * 1024 * 1024)
      const attachmentId = ref.attachmentId ?? ref.id
      reads.push(attachmentId)
      return { mediaType: ref.mediaType, data: Buffer.from(blobs.get(attachmentId), 'base64') }
    },
  }
  const earlier = { role: 'user', content: [image('red')] }
  const first = await captureRequest([earlier], legacyStore)
  const next = await captureRequest([
    earlier,
    { role: 'assistant', content: [{ type: 'text', text: 'Seen.' }] },
    { role: 'user', content: [image('blue')] },
  ], legacyStore)
  assert.deepEqual(first.input[0].content, [expectedImage(red)])
  assert.deepEqual(next.input.slice(0, first.input.length), first.input)
  assert.deepEqual(next.input.at(-1).content, [expectedImage(blue)])
  assert.equal(next.prompt_cache_key, first.prompt_cache_key)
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
