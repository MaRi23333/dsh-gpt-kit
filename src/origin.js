import { AsyncLocalStorage } from 'node:async_hooks'
import { symbols } from '@deepseek-ai/cordis'
import { AgentLoop } from '@deepseek-ai/dsh-agent-loop'
import { apply as nativeCompact } from '@deepseek-ai/dsh-command-compact'
import { BasicCompactionEngine } from '@deepseek-ai/dsh-compaction-basic'
import { isAgentLoopRequest } from '@deepseek-ai/dsh-llm'
import * as sessionApi from '@deepseek-ai/dsh-session'
import { apply as allPromptsTitle } from '@deepseek-ai/dsh-session-title-all-prompts-llm'
import { apply as firstPromptTitle } from '@deepseek-ai/dsh-session-title-first-prompt-llm'
import { SiwcError } from './http.js'
import { createOriginLedger, isExternalInput, isInteractiveInput, isOwnerSubagentNotice } from './origin-ledger.js'
import { providerId } from './request.js'

// DSH 0.3 moved the writer to the store. Use the host's own implementation
// so receipts are committed by the same session runtime that owns the log.
const { appendPluginRecord } = typeof sessionApi.appendPluginRecord === 'function'
  ? sessionApi : await import('@deepseek-ai/dsh-session-store')
if (typeof appendPluginRecord !== 'function') throw new Error('GPT Kit requires DSH session plugin records')

const promptPath = '/api/session/prompt'
const commandPath = '/api/commands/execute'
const queuePath = '/api/session/updateQueue'
const answerPath = '/api/userQuestions/answer'
const ownerPaths = new Set([promptPath, commandPath, queuePath, answerPath])
const prepend = { prepend: true }

function isLoopback(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1'
}

function isLoopbackHost(host) {
  return typeof host === 'string' && /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i.test(host)
}

function isBackgroundNotice(source) {
  return source?.kind === 'tool-jobs' || source?.kind === 'subagent-settled'
}

function isOwnerNotice(message, state) {
  if (message.source?.kind === 'subagent-settled') return isOwnerSubagentNotice(message, state)
  if (message.source?.kind !== 'tool-jobs' || message.source.form !== 'notice') return false
  const [block] = message.content
  const jobId = block?.type === 'text' && /^background job ([\w-]+)(?=[ (\r\n])/.exec(block.text)?.[1]
  return Boolean(jobId && state.ownerJobs.get(jobId))
}

function excludeInput(message, state) {
  const { source, id } = message
  return isExternalInput(source) || (isInteractiveInput(source) && !state.receipts.has(id)) ||
    (isBackgroundNotice(source) && !isOwnerNotice(message, state))
}

export function unauthorizedSource() {
  return new SiwcError('REQUEST_SOURCE_NOT_AUTHORIZED', 'ChatGPT plan usage requires an owner request in the local DSH desktop interface.')
}

export function registerRequestOrigin(ctx, rejected) {
  const ingress = new AsyncLocalStorage()
  const dispatch = new AsyncLocalStorage()
  const ownerTurns = new WeakMap()
  const ledger = createOriginLedger(appendPluginRecord)
  const compactions = new WeakMap()
  const titleRequests = new WeakMap()
  const interruptedQueues = new WeakSet()

  function keepPendingInputWithOwner(agent, id) {
    if (agent.model.current()?.provider !== providerId) return
    const pending = agent.inbox.nextTurn
    if (!pending.some(message => message.id === id)) return
    const state = ledger.read(agent.session)
    const firstVerified = pending.findIndex(message => ledger.isPending(state, message.id))
    if (firstVerified <= 0) return
    const preceding = pending.slice(0, firstVerified)
    const excluded = preceding.filter(message => excludeInput(message, state)).map(message => message.id)
    ledger.recordStep(agent.session, { claimed: [], excluded })
    // A refused standalone turn stops rc.5's queue driver. Keep these older
    // entries visible in the same local transcript while the proved input runs.
    agent.inbox.splice('next-turn', 0, preceding.length, [])
    agent.inbox.splice('next-step', 0, 0, preceding)
  }

  // Cordis 4.2/4.3 check the authentication service accessed by admit() at
  // the caller. DSH 0.4 uses 'connection:authentication'; DSH 0.3 used
  // 'connection.authentication'. Older Connection implementations own
  // authentication directly.
  function listenForOwner(scope) {
    scope.on('connection/request', async (request, _response, next) => {
      const path = request.url?.split('?')[0]
      if (request.method !== 'POST' || !ownerPaths.has(path) || !isLoopbackHost(request.headers.host) ||
        !isLoopback(request.socket.localAddress) || !isLoopback(request.socket.remoteAddress)) return next()
      let peer
      try {
        peer = scope.connection.admit(request)?.peer
      } catch {
        // A connection may be present before its authentication service.
        return next()
      }
      if (peer?.principal?.kind !== 'owner') return next()
      const admission = { path, open: true }
      try {
        return await ingress.run(admission, next)
      } finally {
        admission.open = false
      }
    }, prepend)
  }
  const authService = ctx.get('connection:authentication') ? 'connection:authentication'
    : ctx.get('connection.authentication') ? 'connection.authentication' : undefined
  if (authService) ctx.inject([authService], listenForOwner)
  else listenForOwner(ctx)

  ctx.on('agent/inbox/inserted', ({ agent, message }) => {
    const admission = ingress.getStore()
    const { session } = agent
    const source = message.source
    if (!admission?.open || admission.promptRecorded || !source || isExternalInput(source) || session.header?.origin === 'subagent') return
    const plan = admission.command?.name === 'plan' && admission.command.session === session && source.kind === 'user' && !source.rpcId
    const prompt = admission.path === promptPath && source.rpcId && (source.kind === 'user' || source.kind === 'retry')
    const answer = admission.path === answerPath && source.kind === 'user-question-reply' && source.outcome === 'answered'
    const update = admission.path === queuePath && isInteractiveInput(source)
    if (prompt || plan || answer || update) {
      admission.promptRecorded = ledger.receive(session, message.id, update)
      if (admission.promptRecorded && !update) keepPendingInputWithOwner(agent, message.id)
    }
  })

  ctx.on('agent/pre-step', ({ agent, messages, turn, signal }, next) => {
    const session = agent.session
    if (session.header?.origin === 'subagent') return next()
    const previous = ownerTurns.get(signal)
    const state = ledger.read(session)
    const claimed = new Set(messages.filter(message => !isExternalInput(message.source) && ledger.isPending(state, message.id)).map(message => message.id))
    const continuing = previous?.session === session && previous.turn === turn && previous.owner
    const live = [...claimed].some(id => state.live.has(id)) || [...agent.inbox.nextTurn, ...agent.inbox.nextStep]
      .some(message => state.live.has(message.id) && ledger.isPending(state, message.id))
    const owner = Boolean(continuing || (claimed.size && live))
    const excluded = messages.filter(message => {
      const { source, id } = message
      if (isExternalInput(source)) return true
      if (isBackgroundNotice(source)) return !isOwnerNotice(message, state)
      return (isInteractiveInput(source) || !owner) && !claimed.has(id)
    }).map(message => message.id)
    ledger.recordStep(session, {
      claimed: owner ? [...claimed] : [], excluded,
      ownerTurn: owner && !state.ownerTurns.has(turn) ? turn : undefined,
    })
    ownerTurns.set(signal, { session, turn, owner })
    // rc.5 has already removed these inputs from its inbox. Let the host retain
    // the local conversation, and gate the actual provider dispatch below.
    return next()
  }, prepend)

  ctx.on('session/event', (session, event) => {
    const { type, data } = event
    if (type === 'turn/end' && data.reason?.error?.code === 'REQUEST_SOURCE_NOT_AUTHORIZED') {
      interruptedQueues.add(session)
    } else if (type === 'command/run' && (data.name === 'compact' || data.name === 'plan')) {
      const admission = ingress.getStore()
      if (admission?.open && admission.path === commandPath) admission.command = { session, id: data.commandId, name: data.name }
    } else if (type === 'compaction/start') {
      compactions.set(session, data)
    } else if (type === 'compaction/end') {
      compactions.delete(session)
    } else if (type === 'session/title-llm-request') {
      titleRequests.set(session, data)
    }
  })

  ctx.on('agent/status', ({ agent, status }) => {
    if (status !== 'idle' || !interruptedQueues.delete(agent.session)) return
    // rc.5 does not drain its queued prompts after a failed turn.
    queueMicrotask(() => {
      if (agent.status !== 'idle' || typeof agent.wakeDriver !== 'function') return
      const state = ledger.read(agent.session)
      const pending = [...agent.inbox.nextStep, ...agent.inbox.nextTurn]
        .find(message => state.live.has(message.id) && ledger.isPending(state, message.id))
      if (!pending) return
      keepPendingInputWithOwner(agent, pending.id)
      agent.wakeDriver()
    })
  })

  function isOwnerRequest(options, producer) {
    if (!options.sessionId || !options.signal || options.signal.aborted) return false
    const session = ctx.sessions.get(options.sessionId)
    if (!session || session.header?.origin === 'subagent') return false
    const definedBy = producer?.[symbols.caller]?.fiber?.runtime?.callback
    const calledBy = producer?.ctx?.fiber?.runtime?.callback
    const turn = ownerTurns.get(options.signal)
    if (options.purpose === undefined) {
      return isAgentLoopRequest(options) && definedBy === AgentLoop && turn?.session === session && turn.owner
    }
    if (options.purpose === 'compaction' && definedBy === BasicCompactionEngine) {
      const active = compactions.get(session)
      if (!active) return false
      if (active.turn !== null) return turn?.session === session && turn.owner && turn.turn === active.turn
      const admission = ingress.getStore()
      return calledBy === nativeCompact && admission?.open && admission.command?.session === session &&
        admission.command.name === 'compact' && active.sourceCommandId === admission.command.id
    }
    if (options.purpose === 'session-title' && (definedBy === firstPromptTitle || definedBy === allPromptsTitle)) {
      const request = titleRequests.get(session)
      titleRequests.delete(session)
      const state = ledger.read(session)
      return request?.route?.provider === options.provider && request.route.model === options.model &&
        request.messageSeqs.length > 0 && request.messageSeqs.every(seq => {
          const event = session.eventAt(seq)
          return event?.type === 'user/message' && state.approved.get(event.data.id)?.seq === seq &&
            !isExternalInput(event.data.source)
        })
    }
    return false
  }

  ctx.on('llm/stream', function(options, next) {
    if (options.provider !== providerId) return next()
    if (!isOwnerRequest(options, this[symbols.original])) return (async function* () { yield rejected(options.signal) })()
    return authorizedStream(options, next)
  }, prepend)

  async function* authorizedStream(options, next) {
    const { provider, model, sessionId, purpose, signal } = options
    const session = ctx.sessions.get(sessionId)
    const state = ledger.read(session)
    const users = options.messages.filter(message => message.role === 'user')
    const ignored = new Set()
    for (const [index, message] of users.entries()) {
      if (message.source?.kind === 'subagent-settled') {
        const original = state.ownerChildNotices.get(message.id)?.event
        if (!isOwnerSubagentNotice(message, state) || !original || message !== session.deriveEventMessage(original)) ignored.add(index)
        continue
      }
      const original = state.approved.get(message.id)
      if (isExternalInput(message.source) || (state.excluded.has(message.id) &&
          (!original || message !== session.deriveEventMessage(original)))) ignored.add(index)
    }
    const permit = { provider, model, sessionId, purpose, signal, ignored, userIds: users.map(message => message.id), used: false }
    const iterator = dispatch.run(permit, () => next()[Symbol.asyncIterator]())
    let done = false
    try {
      while (!done) {
        const step = await dispatch.run(permit, () => iterator.next())
        done = step.done
        if (!done) yield step.value
      }
    } finally {
      if (!done) await dispatch.run(permit, () => iterator.return?.())
    }
  }

  // The host may project or clone the request between its waterfall and the adapter.
  // A one-use permit keeps direct adapter calls outside the authorized iteration from dispatching.
  function assertSource(options, consume = true) {
    const permit = dispatch.getStore()
    if (!permit || permit.used || permit.provider !== options.provider || permit.model !== options.model ||
      permit.sessionId !== options.sessionId || permit.purpose !== options.purpose || permit.signal !== options.signal) {
      throw unauthorizedSource()
    }
    if (!consume) return options
    permit.used = true
    if (!permit.ignored.size) return options
    // rc.5 projects attachments before calling the adapter, preserving user
    // order. Verify that alignment before applying occurrence-based exclusions.
    const users = options.messages.filter(message => message.role === 'user')
    if (users.length !== permit.userIds.length || users.some((message, index) => message.id !== permit.userIds[index])) {
      throw unauthorizedSource()
    }
    let index = 0
    return { ...options, messages: options.messages.filter(message => message.role !== 'user' || !permit.ignored.has(index++)) }
  }
  return {
    assertSource,
    canPrepare(signal, resolvingModel) {
      if (signal?.aborted) return false
      const permit = dispatch.getStore()
      const admission = ingress.getStore()
      return Boolean((permit && !permit.used && permit.signal === signal) || ownerTurns.get(signal)?.owner ||
        (resolvingModel && admission?.open && (admission.path === promptPath || admission.command?.name === 'plan')))
    },
  }
}
