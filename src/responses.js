import { failFromEvent, incompleteResponse, isExpiredAccess, responseError, resource, SiwcError } from './http.js'
import { projectImages } from './images.js'
import { completedItemBlocks, responseOutput, responsesRequest, toolNamespace } from './request.js'

const transientNetworkCodes = new Set([
  'ECONNRESET', 'ECONNABORTED', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
])

function isTransientNetworkFailure(error) {
  return transientNetworkCodes.has(error?.code) || transientNetworkCodes.has(error?.cause?.code)
}

function networkWait(signal, idleMs) {
  const timeout = new AbortController()
  const combined = signal ? AbortSignal.any([signal, timeout.signal]) : timeout.signal
  return {
    signal: combined,
    async read(operation) {
      combined.throwIfAborted()
      const timer = setTimeout(() => timeout.abort(new SiwcError('STREAM_IDLE_TIMEOUT', 'OpenAI stopped sending data before completing the response.')), idleMs)
      let stop
      try {
        const aborted = new Promise((_, reject) => {
          stop = () => reject(combined.reason)
          combined.addEventListener('abort', stop, { once: true })
        })
        return await Promise.race([operation(), aborted])
      } finally {
        clearTimeout(timer)
        combined.removeEventListener('abort', stop)
      }
    },
  }
}

const sseFields = ['data', 'event', 'id', 'retry']
const sniffLimit = 2_048
const jsonLimit = 8 * 1024 * 1024

function bodyFormat(prefix, declaredType) {
  const start = prefix.trimStart()
  if (!start) return
  if (start.startsWith('{') || start.startsWith('[')) return 'JSON'
  if (start.startsWith('<')) return 'markup'
  if (start.startsWith(':') || /^(?:data|event|id|retry)[:\r\n]/.test(start) || declaredType === 'text/event-stream') return 'SSE'
  if (!sseFields.some(field => field.startsWith(start))) return 'unrecognized text or binary'
}

function jsonEvent(text, wire) {
  let value
  try { value = JSON.parse(text) } catch {
    wire.format = 'malformed JSON'
    throw new SiwcError('INVALID_STREAM', 'OpenAI returned malformed JSON instead of a Responses stream.')
  }
  if (value?.error != null || value?.detail != null || value?.code != null ||
      (value?.object === 'response' && value.status === 'failed')) {
    wire.format = 'JSON error envelope'
    return { type: 'response.failed', response: value }
  }
  if (value?.object === 'response' && value.status === 'incomplete') {
    wire.format = 'incomplete Responses JSON'
    return { type: 'response.incomplete', response: value }
  }
  if (value?.object === 'response' && value.status === 'completed' && Array.isArray(value.output)) {
    wire.format = 'completed Responses JSON without an SSE terminal event'
    throw new SiwcError('RESPONSE_STREAM_REQUIRED', 'OpenAI returned a completed JSON object outside the expected Responses stream.')
  }
  wire.format = Array.isArray(value) ? 'unexpected JSON array' : 'unexpected JSON payload'
  throw new SiwcError('INVALID_STREAM', 'OpenAI returned JSON without a completed Responses result.')
}

async function* events(response, network, wire) {
  if (!response.body) throw new SiwcError('INVALID_STREAM', 'OpenAI returned an empty response.')
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let pending = ''
  let data = []
  try {
    while (true) {
      const { value, done } = await network.read(() => reader.read())
      wire.bytes += value?.byteLength ?? 0
      pending += decoder.decode(value, { stream: !done })
      wire.format ??= bodyFormat(pending, wire.contentType)
      if (wire.format === 'JSON') {
        if (wire.bytes > jsonLimit) throw new SiwcError('INVALID_STREAM', 'OpenAI returned an oversized JSON response.')
        if (done) { yield jsonEvent(pending, wire); return }
        continue
      }
      if (wire.format !== 'SSE') {
        if (!wire.format && !done && wire.bytes < sniffLimit) continue
        throw new SiwcError('INVALID_STREAM', wire.bytes === 0 ? 'OpenAI returned an empty response.'
          : 'OpenAI returned a body that could not be read as Responses events.')
      }
      let newline
      while ((newline = pending.search(/[\r\n]/)) >= 0) {
        const carriageReturn = pending[newline] === '\r'
        if (carriageReturn && newline === pending.length - 1 && !done) break
        const line = pending.slice(0, newline)
        pending = pending.slice(newline + (carriageReturn && pending[newline + 1] === '\n' ? 2 : 1))
        if (!line && data.length) {
          const payload = data.join('\n')
          data = []
          if (payload !== '[DONE]') {
            let event
            try { event = JSON.parse(payload) } catch {
              wire.format = 'SSE with malformed event JSON'
              throw new SiwcError('INVALID_STREAM', 'OpenAI returned a malformed streaming event.')
            }
            wire.events++
            yield event
          }
        } else if (line.startsWith('data:')) {
          data.push(line.slice(5).replace(/^ /, ''))
        }
      }
      if (done) break
    }
  } finally {
    void reader.cancel().catch(() => undefined)
    reader.releaseLock()
  }
}

function responseWire(response) {
  const type = response.headers.get('content-type')
  const mediaType = type?.split(';', 1)[0].trim()
  const id = response.headers.get('x-request-id')
  return {
    status: response.status, bytes: 0, events: 0,
    contentType: mediaType && /^[\w.+-]{1,64}\/[\w.+-]{1,64}$/.test(mediaType) ? mediaType.toLowerCase()
      : type === null ? undefined : 'invalid',
    requestId: id && /^(?:req_[a-z0-9-]{1,96}|[a-f0-9]{16,64}|[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})$/i.test(id) ? id : undefined,
  }
}

function diagnosed(error, wire) {
  // Describe the body shape and size without retaining any of its values.
  const body = wire.format ?? (wire.bytes ? 'unidentified prefix' : 'empty')
  const diagnostic = `HTTP ${wire.status}, content-type=${wire.contentType ?? 'missing'}, x-request-id=${wire.requestId ?? 'unavailable'}, body=${body} (${wire.bytes} bytes read${wire.events ? ', ' + wire.events + ' events' : ''})`
  const failure = error instanceof SiwcError ? error
    : isTransientNetworkFailure(error) ? new SiwcError('STREAM_INTERRUPTED', 'Could not finish reading the OpenAI response.')
      : new SiwcError('INVALID_STREAM', 'Could not read the OpenAI response.')
  return new SiwcError(failure.code, `${failure.message} (${diagnostic})`, {
    status: wire.status, requestId: wire.requestId, diagnostic,
  })
}

function invalidStream(detail) {
  return new SiwcError('INVALID_STREAM', `OpenAI stream integrity check failed: ${detail}.`)
}

function indexOfItem(value) {
  return Number.isSafeInteger(value) && value >= 0
}

function checkItem(row, item) {
  const kind = row.added?.type ?? row.completed?.type
  if (!item) throw invalidStream('a previously streamed output item is absent')
  if (row.id && item.id !== row.id) throw invalidStream(item.id === undefined ? 'a streamed output item ID is absent' : 'an output item ID changed')
  if (kind && item.type !== kind) throw invalidStream('an output item type changed')
  if ((row.finalArguments !== undefined && item.arguments !== row.finalArguments) ||
      (row.completed?.type === 'function_call' && item.arguments !== row.completed.arguments)) throw invalidStream('completed function arguments changed')
}

function updatePart(row, index, delta, finalText, done) {
  if (!indexOfItem(index)) return
  const part = row.parts.get(index) ?? { text: '', done: false }
  if (typeof delta === 'string' && !part.done) part.text += delta
  if (typeof finalText === 'string') {
    if (!finalText.startsWith(part.text)) throw invalidStream('completed text differed from the streamed text')
    part.text = finalText
  }
  part.done ||= done
  row.parts.set(index, part)
}

// DSH orders blocks by their first appearance. Wait for earlier items (which
// may be invisible) before starting later items, and close blocks at commit.
class ResponseProgress {
  constructor(allowedTools) {
    this.allowedTools = allowedTools
    this.items = new Map()
    this.blocks = new Map()
    this.nextOutput = 0
  }

  item(index) {
    if (!this.items.has(index)) this.items.set(index, { parts: new Map(), nextPart: 0, summary: '', arguments: '' })
    return this.items.get(index)
  }

  *accept(event) {
    const index = event.output_index
    if (!indexOfItem(index) || index < this.nextOutput) return
    const row = this.item(index)
    const itemId = event.item_id ?? event.item?.id
    if (row.id && itemId && row.id !== itemId) throw invalidStream('a streaming event changed the output item ID')
    row.id ??= itemId
    switch (event.type) {
      case 'response.output_item.added':
        row.added = event.item
        break
      case 'response.output_item.done':
        checkItem(row, event.item)
        row.completed = event.item
        row.done = true
        break
      case 'response.output_text.delta': case 'response.refusal.delta':
        updatePart(row, event.content_index, event.delta)
        break
      case 'response.output_text.done': case 'response.refusal.done':
        updatePart(row, event.content_index, undefined, event.text ?? event.refusal, true)
        break
      case 'response.content_part.done':
        updatePart(row, event.content_index, undefined, event.part?.text ?? event.part?.refusal, true)
        break
      case 'response.reasoning_summary_text.delta':
        row.reasoning = true
        updatePart(row, event.summary_index, event.delta)
        break
      case 'response.reasoning_summary_text.done': case 'response.reasoning_summary_part.done':
        row.reasoning = true
        updatePart(row, event.summary_index, undefined, event.text ?? event.part?.text, true)
        break
      case 'response.function_call_arguments.delta':
        if (typeof event.delta === 'string' && row.finalArguments === undefined) row.arguments += event.delta
        break
      case 'response.function_call_arguments.done':
        if (typeof event.arguments !== 'string' || !event.arguments.startsWith(row.arguments) ||
            (row.finalArguments !== undefined && row.finalArguments !== event.arguments)) throw invalidStream('completed function arguments differed from the streamed arguments')
        row.arguments = event.arguments
        row.finalArguments = event.arguments
        break
      default: return
    }
    yield* this.drain()
  }

  *drain() {
    for (let row; (row = this.items.get(this.nextOutput)); this.nextOutput++) {
      const index = this.nextOutput
      const call = row.added
      if (call?.type === 'function_call' && call.call_id && call.name) {
        if (call.namespace && call.namespace !== toolNamespace) throw invalidStream('a function call used a different namespace')
        yield* this.delta(`${index}:0`, 'tool-call', row.arguments, call.call_id, call.name)
      }
      for (let part; (part = row.parts.get(row.nextPart)); row.nextPart++) {
        if (row.reasoning) {
          const text = [row.summary, part.text].filter(Boolean).join('\n')
          yield* this.delta(`${index}:0`, 'reasoning', text)
          if (part.done) row.summary = text
        } else {
          yield* this.delta(`${index}:${row.nextPart}`, 'text', part.text)
        }
        if (!part.done) break
      }
      if (!row.done) break
      for (const entry of completedItemBlocks(row.completed, index)) yield* this.preview(entry)
    }
  }

  *delta(key, type, value, id, name) {
    let current = this.blocks.get(key)
    const started = Boolean(current)
    if (!current) {
      if (type !== 'tool-call' && !value) return
      if (type === 'tool-call' && !this.allowedTools.has(name)) {
        throw new SiwcError('UNEXPECTED_TOOL_CALL', 'OpenAI requested a tool unavailable for this call.')
      }
      current = { index: this.blocks.size, type, value: '', id, name }
      this.blocks.set(key, current)
      yield { type: 'block-start', index: current.index, blockType: type }
    }
    if (current.type !== type || current.id !== id || current.name !== name || !value.startsWith(current.value)) throw invalidStream('a streamed block changed type, identity, or content')
    const addition = value.slice(current.value.length)
    current.value = value
    if (type === 'tool-call' && (addition || !started)) {
      yield { type: 'tool-call-delta', index: current.index, id, name, argumentsDelta: addition }
    } else if (addition) {
      yield { type: type === 'reasoning' ? 'reasoning-delta' : 'text-delta', index: current.index, text: addition }
    }
  }

  *preview({ key, block }) {
    if (block.type === 'tool-call') yield* this.delta(key, block.type, block.arguments, block.id, block.name)
    else yield* this.delta(key, block.type, block.text)
  }

  *truncate(output) {
    if (output != null && !Array.isArray(output)) throw invalidStream('the terminal output is not an array')
    const positions = new Set([...this.items.keys(), ...(output?.keys() ?? [])])
    const entries = []
    for (const index of [...positions].sort((a, b) => a - b)) {
      const row = this.items.get(index)
      const terminal = output?.[index]
      if (row && terminal) checkItem(row, terminal)
      const item = terminal ?? row?.completed
      const shape = item ?? row?.added
      if (row?.reasoning || (shape && (shape.type !== 'message' || shape.role !== 'assistant'))) continue
      const parts = new Map([...(row?.parts ?? [])].map(([position, part]) => [position, part.text]))
      for (const { key, block } of completedItemBlocks(item, index)) {
        const position = Number(key.split(':')[1])
        if (!block.text.startsWith(parts.get(position) ?? '')) throw invalidStream('truncated text differed from the streamed text')
        parts.set(position, block.text)
      }
      for (const [position, text] of [...parts].sort(([a], [b]) => a - b)) {
        if (text) entries.push({ key: `${index}:${position}`, block: { type: 'text', text } })
      }
    }
    if (!entries.some(({ block }) => block.text.trim())) return false
    const streamed = [...this.blocks].filter(([, block]) => block.type === 'text')
    if (streamed.some(([key], index) => entries[index]?.key !== key)) throw invalidStream('truncated block order differed from the streamed blocks')
    for (const entry of entries) {
      yield* this.preview(entry)
      yield { type: 'block-end', index: this.blocks.get(entry.key).index, block: entry.block }
    }
    return true
  }

  finalOutput(snapshot) {
    if (snapshot != null && !Array.isArray(snapshot)) throw invalidStream('the terminal output is not an array')
    if (snapshot?.length) return snapshot
    // SIWC can deliver full items in output_item.done and an empty terminal output.
    const output = []
    for (let index = 0; index < this.items.size; index++) {
      const row = this.items.get(index)
      if (!row?.completed) throw invalidStream('the terminal output is empty and an item did not finish')
      output.push(row.completed)
    }
    if (!output.length) throw invalidStream('the terminal event has no completed output items')
    return output
  }

  *complete(output, blocks) {
    for (const [index, row] of this.items) checkItem(row, output[index])
    const calls = new Set()
    for (const { block } of blocks) {
      if (block.type !== 'tool-call') continue
      if (calls.has(block.id) || !this.allowedTools.has(block.name)) {
        throw new SiwcError('UNEXPECTED_TOOL_CALL', 'OpenAI returned a duplicate or unavailable tool call.')
      }
      calls.add(block.id)
    }
    for (let index = this.nextOutput; index < output.length; index++) {
      const row = this.item(index)
      row.completed = output[index]
      row.done = true
    }
    yield* this.drain()
    if ([...this.blocks].some(([key, block]) => blocks[block.index]?.key !== key)) throw invalidStream('completed block order differed from the streamed blocks')
    for (const entry of blocks) {
      yield* this.preview(entry)
      yield { type: 'block-end', index: this.blocks.get(entry.key).index, block: entry.block }
    }
  }
}

const count = value => Number.isSafeInteger(value) && value >= 0 ? value : undefined

export function tokenUsage(raw) {
  const input = count(raw?.input_tokens)
  const output = count(raw?.output_tokens)
  if (input === undefined || output === undefined) return undefined
  const read = count(raw.input_tokens_details?.cached_tokens)
  const write = count(raw.input_tokens_details?.cache_write_tokens)
  const reasoning = count(raw.output_tokens_details?.reasoning_tokens)
  const cache = (read ?? 0) + (write ?? 0)
  if (cache > input) return undefined
  return {
    inputTokens: input - cache, outputTokens: output,
    ...(raw.total_tokens === input + output ? { totalTokens: raw.total_tokens } : {}),
    ...(read === undefined ? {} : { cacheReadTokens: read }),
    ...(write === undefined ? {} : { cacheWriteTokens: write }),
    ...(reasoning === undefined || reasoning > output ? {} : { reasoningTokens: reasoning }),
  }
}

async function send(fetcher, account, request, headers, signal) {
  signal?.throwIfAborted()
  try {
    return await fetcher(`${resource}/responses`, {
      method: 'POST', redirect: 'error', signal,
      headers: {
        ...headers,
        authorization: `Bearer ${account.tokens.access}`, 'content-type': 'application/json', accept: 'text/event-stream',
        // SIWC HTTP uses the same scoped key for session affinity.
        ...(request.prompt_cache_key ? { session_id: request.prompt_cache_key } : {}),
      },
      body: JSON.stringify(request),
    })
  } catch (error) {
    signal?.throwIfAborted()
    if (!isTransientNetworkFailure(error)) throw error
    throw new SiwcError('CHATGPT_REQUEST_FAILED', 'The connection to OpenAI was interrupted.')
  }
}

export async function* streamResponse({ accounts, account, options, fetcher = fetch, headers, features, onRequest, classifyContext, idleMs = 180_000 }) {
  const projected = await projectImages(options, features)
  const { request, prefixDigest, modes } = responsesRequest(projected, account.connectionId, features)
  const signal = options.signal
  const network = networkWait(signal, idleMs)
  onRequest?.(modes)
  let response = await network.read(() => send(fetcher, account, request, headers, network.signal))
  if (response.status === 401) {
    const rejection = await network.read(() => responseError(response, classifyContext))
    if (!isExpiredAccess(rejection)) throw rejection
    const refreshed = await accounts.access(account, signal, account.tokens.access)
    response = await network.read(() => send(fetcher, refreshed, request, headers, network.signal))
  }
  if (!response.ok) throw await network.read(() => responseError(response, classifyContext))
  const wire = responseWire(response)
  try {
    yield* projectResponse(response, network, wire, { options, account, request, prefixDigest, modes, classifyContext })
  } catch (error) {
    signal?.throwIfAborted()
    throw diagnosed(error, wire)
  }
}

async function* projectResponse(response, network, wire, { options, account, request, prefixDigest, modes, classifyContext }) {
  const completedReasoning = new Map()
  const tools = options.purpose === 'compaction' ? [] : request.tools?.find(tool => tool.type === 'namespace')?.tools ?? []
  const progress = new ResponseProgress(new Set(tools.map(tool => tool.name)))
  let responseId
  for await (const event of events(response, network, wire)) {
    options.signal?.throwIfAborted()
    if (!event?.type) continue
    if (typeof event.response?.id === 'string') {
      if (responseId !== undefined && event.response.id !== responseId) throw invalidStream('the response ID changed')
      responseId = event.response.id
    }
    if (event?.type === 'response.output_item.done' && event.item?.type === 'reasoning' &&
        typeof event.item.id === 'string' && typeof event.item.encrypted_content === 'string') {
      completedReasoning.set(event.item.id, event.item.encrypted_content)
    }
    if (event.type === 'response.failed' || event.type === 'error') {
      throw failFromEvent(event.response ?? event, wire.requestId, classifyContext)
    }
    if (event.type === 'response.incomplete') {
      const terminal = event.response
      if (options.purpose === undefined && wire.format === 'SSE' && terminal?.incomplete_details?.reason === 'max_output_tokens' &&
          terminal.error == null && (terminal.status === undefined || terminal.status === 'incomplete')) {
        // rc.5 keeps partial text with max-tokens and discards every tool call.
        // Replay the visible message normally, without committing incomplete provider items.
        const hasText = yield* progress.truncate(terminal.output)
        const usage = tokenUsage(terminal.usage)
        if (usage) yield { type: 'usage', usage }
        if (hasText) {
          yield { type: 'finish', reason: { kind: 'max-tokens' } }
          return
        }
      }
      throw incompleteResponse(terminal, wire.requestId)
    }
    if (event.type !== 'response.completed') {
      yield* progress.accept(event)
      continue
    }
    const terminal = event.response
    if (!terminal || terminal.error != null || (terminal.status !== undefined && terminal.status !== 'completed')) {
      throw invalidStream('the terminal event did not confirm completion')
    }
    const output = progress.finalOutput(terminal.output).map(item => {
      if (item?.type === 'reasoning' && !item.encrypted_content && completedReasoning.has(item.id)) {
        return { ...item, encrypted_content: completedReasoning.get(item.id) }
      }
      return item
    })
    const { blocks, replayState } = responseOutput(output, options.model, account.connectionId, prefixDigest, options.sessionId, modes)
    yield* progress.complete(output, blocks)
    const usage = tokenUsage(terminal.usage)
    if (usage) yield { type: 'usage', usage }
    yield { type: 'finish', reason: { kind: blocks.some(({ block }) => block.type === 'tool-call') ? 'tool-calls' : 'stop' },
      ...(replayState ? { replayState: replayState(blocks) } : {}) }
    return
  }
  throw new SiwcError('STREAM_INTERRUPTED', 'The OpenAI stream ended before a completed response.')
}
