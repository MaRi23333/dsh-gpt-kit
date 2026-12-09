import { createHash } from 'node:crypto'
import { SiwcError } from './http.js'

export const toolNamespace = 'dsh'
export const providerId = 'chatgpt-plan'
const unsupportedClientCalls = new Set([
  'apply_patch_call', 'computer_call', 'custom_tool_call', 'local_shell_call', 'mcp_approval_request', 'shell_call',
])

function textOf(block) {
  if (block.type === 'text' && typeof block.text === 'string') return block.text
  throw new SiwcError('UNSUPPORTED_CONTENT', 'This build supports text input and text tool results.')
}

function sameReplay(replay, model, connectionId, sessionId) {
  return replay?.version === 2 && replay.connectionId === connectionId && replay.model === model && replay.sessionId === sessionId
}

function assistantItems(message, model, connectionId, sessionId, prefixDigest) {
  const replay = message.source?.replayState?.response
  if (message.source?.provider === providerId && message.source.model === model && sameReplay(replay, model, connectionId, sessionId) &&
      replay.prefixDigest === prefixDigest &&
      Array.isArray(replay.items) && Array.isArray(replay.order) &&
      replay.digest === contentDigest(message.content)) {
    try {
      const items = replay.items.map(normalizedItem)
      const entries = outputBlocks(items)
      const byKey = new Map(entries.map(entry => [entry.key, entry.block]))
      const reordered = replay.order.map(key => byKey.get(key))
      if (replayable(items) && reordered.length === entries.length && new Set(replay.order).size === entries.length &&
          reordered.every(Boolean) && contentDigest(reordered) === replay.digest) {
        return items.filter(item => item.type !== 'reasoning' || item.encrypted_content)
      }
    } catch { /* Reconstruct visible history when native replay is invalid. */ }
  }
  return message.content.flatMap(block => {
    if (block.type === 'reasoning') return []
    if (block.type === 'tool-call') {
      return [{
        type: 'function_call', call_id: block.id, name: block.name, arguments: block.arguments, namespace: toolNamespace,
      }]
    }
    return [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: textOf(block), annotations: [] }] }]
  })
}

function inputContent(block) {
  if (block.type === 'image' && typeof block.requestUrl === 'string') {
    return { type: 'input_image', image_url: block.requestUrl, detail: 'auto' }
  }
  return { type: 'input_text', text: textOf(block) }
}

function toolOutput(message) {
  const error = message.isError ? 'Tool execution failed.\n' : ''
  if (message.content.some(block => block.type === 'image')) {
    return [...(error ? [{ type: 'input_text', text: error }] : []), ...message.content.map(inputContent)]
  }
  return error + message.content.map(textOf).join('\n')
}

function inputItems(message, model, connectionId, sessionId, prefixDigest) {
  switch (message.role) {
    case 'assistant': return assistantItems(message, model, connectionId, sessionId, prefixDigest)
    case 'tool': return [{
      type: 'function_call_output', call_id: message.toolCallId,
      output: toolOutput(message),
    }]
    case 'system': case 'developer': case 'user': return [{
      type: 'message', role: message.role === 'system' ? 'developer' : message.role,
      content: message.content.map(inputContent),
    }]
    default: throw new SiwcError('UNSUPPORTED_CONTENT', 'This message role is unavailable on the ChatGPT plan route.')
  }
}

function functions(tools) {
  return tools.map(tool => {
    if (!/^[\w-]{1,64}$/.test(tool.name)) throw new SiwcError('UNSUPPORTED_TOOL', 'A DSH tool has an unsupported name.')
    return {
      type: 'function', name: tool.name, description: tool.description,
      parameters: tool.parameters ?? { type: 'object', properties: {} }, strict: false,
    }
  })
}

export function assertInferencePurpose(options, settings = {}) {
  if (options.purpose && options.purpose !== 'compaction' && !(options.purpose === 'session-title' && settings.automaticTitles)) {
    throw new SiwcError('PURPOSE_NOT_AUTHORIZED', 'This background task has no ChatGPT plan authorization.')
  }
}

export function responsesRequest(options, connectionId, { model, settings = {}, latestModes } = {}) {
  assertInferencePurpose(options, settings)
  const title = options.purpose === 'session-title'
  const compaction = options.purpose === 'compaction'
  const precedingModes = compaction ? latestModes ?? lastResponseModes(options.messages, options, connectionId) : undefined
  const reasoningEffort = precedingModes ? precedingModes.reasoningEffort : options.reasoningEffort
  const reasoningSummary = !title && (precedingModes
    ? precedingModes.reasoningSummary === true
    : model?.reasoningSummary === true && (reasoningEffort ?? model.reasoningDefaultEffort) !== 'none')
  const functionTools = functions(title ? [] : (options.tools ?? []))
  const tools = functionTools.length ? [{
    type: 'namespace', name: toolNamespace, description: 'DeepSeek Harness tools', tools: functionTools,
  }] : []
  const prefix = createHash('sha256').update(JSON.stringify(tools)).update('\n')
  const input = []
  const append = item => {
    input.push(item)
    prefix.update(JSON.stringify(item)).update('\n')
  }
  if (options.system) append({ type: 'message', role: 'developer', content: [{ type: 'input_text', text: options.system }] })
  for (const message of options.messages) {
    const preceding = message.role === 'assistant' ? prefix.copy().digest('base64url') : undefined
    for (const item of inputItems(message, options.model, connectionId, options.sessionId, preceding)) append(item)
  }
  const promptCacheKey = options.sessionId === undefined ? undefined : createHash('sha256')
    .update(JSON.stringify(title ? [connectionId, options.model, options.sessionId, 'session-title'] : [connectionId, options.model, options.sessionId])).digest('base64url')
  const request = {
    model: options.model, input, store: false, stream: true,
    ...(tools.length ? { tools } : {}),
    ...(promptCacheKey ? { prompt_cache_key: promptCacheKey } : {}),
    ...(compaction && tools.length ? { tool_choice: 'none' } : {}),
    ...(reasoningEffort || reasoningSummary ? { reasoning: {
      ...(reasoningEffort ? { effort: reasoningEffort } : {}), ...(reasoningSummary ? { summary: 'auto' } : {}),
    } } : {}),
  }
  return { request, prefixDigest: prefix.digest('base64url'), modes: {
    ...(reasoningEffort ? { reasoningEffort } : {}), reasoningSummary,
  } }
}

export function lastResponseModes(messages, { model, sessionId }, connectionId) {
  return messages.findLast(message => message.source?.provider === providerId &&
    sameReplay(message.source?.replayState?.response, model, connectionId, sessionId))?.source.replayState.response.modes
}

function contentDigest(blocks) {
  const ordered = blocks.map(block => block.type === 'tool-call'
    ? [block.type, block.id, block.name, block.arguments] : [block.type, block.text])
  return createHash('sha256').update(JSON.stringify(ordered)).digest('base64url')
}

function normalizedItem(item) {
  if (!item || typeof item !== 'object') return
  if (unsupportedClientCalls.has(item.type) || (item.type === 'tool_search_call' && item.execution === 'client')) {
    throw new SiwcError('UNEXPECTED_TOOL_CALL', 'OpenAI requested an unsupported client tool.')
  }
  const id = typeof item.id === 'string' ? { id: item.id } : {}
  const status = item.status === 'completed' ? { status: item.status } : {}
  if (item.type === 'message' && item.role === 'assistant' && Array.isArray(item.content)) {
    const content = item.content.map(part => {
      if (part?.type === 'output_text' && typeof part.text === 'string') return { type: 'output_text', text: part.text, annotations: [] }
      if (part?.type === 'refusal' && typeof part.refusal === 'string') return { type: 'refusal', refusal: part.refusal }
    })
    const phase = ['commentary', 'final_answer'].includes(item.phase) ? { phase: item.phase } : {}
    return { type: 'message', ...id, ...status, ...phase, role: 'assistant', content }
  }
  if (item.type === 'reasoning') {
    const summary = Array.isArray(item.summary) ? item.summary.flatMap(part =>
      part?.type === 'summary_text' && typeof part.text === 'string' ? [{ type: 'summary_text', text: part.text }] : []) : []
    return {
      type: 'reasoning', ...id, ...status, summary,
      ...(typeof item.encrypted_content === 'string' ? { encrypted_content: item.encrypted_content } : {}),
    }
  }
  if (item.type === 'function_call') {
    if (typeof item.call_id !== 'string' || !item.call_id || typeof item.name !== 'string' || !item.name ||
        typeof item.arguments !== 'string' || (item.namespace && item.namespace !== toolNamespace)) {
      throw new SiwcError('UNEXPECTED_TOOL_CALL', 'OpenAI returned an invalid DSH tool call.')
    }
    return { type: 'function_call', ...id, ...status, call_id: item.call_id, name: item.name, arguments: item.arguments, namespace: toolNamespace }
  }
}

function replayable(items) {
  return items.every(item => item && (item.type !== 'message' || item.content.every(Boolean)))
}

export function responseOutput(output, model, connectionId, prefixDigest, sessionId, modes) {
  const items = output.map(normalizedItem)
  const blocks = outputBlocks(items)
  const canReplay = replayable(items)
  if (!canReplay && !blocks.length) throw new SiwcError('UNSUPPORTED_OUTPUT', 'OpenAI returned no supported response content.')
  return { blocks, replayState: canReplay ? ordered => ({ response: {
    version: 2, connectionId, model, prefixDigest, items, ...(sessionId === undefined ? {} : { sessionId }), modes,
    order: ordered.map(entry => entry.key), digest: contentDigest(ordered.map(entry => entry.block)),
  } }) : undefined }
}

function outputBlocks(items) {
  return items.flatMap(itemBlocks)
}

export function completedItemBlocks(item, index) {
  return itemBlocks(normalizedItem(item), index)
}

function itemBlocks(item, index) {
  if (!item) return []
  if (item.type === 'message') return item.content.flatMap((part, partIndex) => {
    if (!part) return []
    const text = part.type === 'refusal' ? part.refusal : part.text
    return text ? [{ key: `${index}:${partIndex}`, block: { type: 'text', text } }] : []
  })
  if (item.type === 'reasoning') {
    const text = item.summary.map(part => part.text).filter(Boolean).join('\n')
    return text ? [{ key: `${index}:0`, block: { type: 'reasoning', text } }] : []
  }
  return [{ key: `${index}:0`, block: { type: 'tool-call', id: item.call_id, name: item.name, arguments: item.arguments } }]
}
