const receiptType = 'plugin:dsh-gpt-kit/owner-receipt'
const stepType = 'plugin:dsh-gpt-kit/source-step'

export function isExternalInput(source) {
  return Boolean(source?.principal && source.principal.kind !== 'owner') ||
    ['webhook', 'schedule', 'goal'].includes(source?.kind)
}

export function isInteractiveInput(source) {
  return ['user', 'retry', 'user-question-reply'].includes(source?.kind)
}

export function isOwnerSubagentNotice(message, state) {
  const { source, id } = message
  return source?.kind === 'subagent-settled' && source.form === 'notice' && !isExternalInput(source) &&
    state.ownerChildNotices.get(id)?.childId === source.senderSessionId && Boolean(source.senderSessionId)
}

function applyRecord(state, event) {
  const { type, data, seq } = event
  if (type === 'agent/inbox/spliced') {
    for (const { id, source } of data.inserted) {
      const previous = state.insertions.get(id)
      const childSeq = state.ownerChildren.get(source?.senderSessionId)
      // An inherited catalog entry describes the original parent. Only notices
      // also inherited from that parent can use it.
      if (!previous && source?.kind === 'subagent-settled' && source.form === 'notice' && !isExternalInput(source) &&
          childSeq !== undefined && (childSeq < state.inheritedEventCount) === (seq < state.inheritedEventCount)) {
        state.ownerChildNotices.set(id, { childId: source.senderSessionId })
      }
      state.insertions.set(id, { seq, previous: previous?.seq })
    }
  } else if (type === receiptType && event.ignorable === true) {
    if (state.insertions.get(data.id)?.seq === data.splice && Number.isSafeInteger(data.splice) && data.splice < seq) {
      state.receipts.set(data.id, data.splice)
    }
  } else if (type === stepType && event.ignorable === true) {
    for (const id of data.claimed ?? []) {
      state.consumed.add(id)
      state.live.delete(id)
    }
    for (const id of data.excluded ?? []) state.excluded.add(id)
    if (Number.isSafeInteger(data.ownerTurn)) state.ownerTurns.add(data.ownerTurn)
  } else if (type === 'user/message') {
    if (state.consumed.has(data.id) && !state.excluded.has(data.id) && !state.approved.has(data.id)) state.approved.set(data.id, event)
    if (isOwnerSubagentNotice(data, state)) state.ownerChildNotices.get(data.id).event ??= event
  } else if (type === 'turn/start') {
    state.openTurn = data.turn
  } else if (type === 'turn/end' && state.openTurn === data.turn) {
    state.openTurn = undefined
  } else if (type === 'subagent/catalog' && state.ownerTurns.has(state.openTurn)) {
    state.ownerChildren.set(data.childId, seq)
  } else if (type === 'tool/call') {
    if (state.ownerTurns.has(data.turn)) state.ownerCalls.add(data.callId)
    else state.ownerCalls.delete(data.callId)
  } else if (type === 'tool/result') {
    state.ownerCalls.delete(data.message.toolCallId)
  } else if (type === 'tool/ptc-dispatch-start' && state.ownerCalls.has(data.rootCallId)) {
    state.ownerLeaves.set(data.subCallId, data.rootCallId)
  } else if (type === 'tool/ptc-dispatch') {
    state.ownerLeaves.delete(data.subCallId)
  } else if (type === 'job/registered') {
    const { callId, rootCallId } = data.toolCall ?? {}
    const ownedLeaf = state.ownerLeaves.has(callId) && state.ownerLeaves.get(callId) === rootCallId && state.ownerCalls.has(rootCallId)
    if (state.ownerCalls.has(callId) || ownedLeaf) state.ownerJobs.set(data.jobId, false)
  } else if (type === 'job/settled' && state.ownerJobs.has(data.jobId)) {
    state.ownerJobs.set(data.jobId, data.cause !== 'teardown')
  }
}

export function createOriginLedger(appendRecord) {
  const sessions = new WeakMap()

  function read(session) {
    let state = sessions.get(session)
    if (!state) {
      state = {
        offset: 0, inheritedEventCount: session.inheritedEventCount ?? 0,
        insertions: new Map(), receipts: new Map(), consumed: new Set(), live: new Set(),
        excluded: new Set(), approved: new Map(), ownerTurns: new Set(),
        ownerCalls: new Set(), ownerLeaves: new Map(), ownerJobs: new Map(),
        ownerChildren: new Map(), ownerChildNotices: new Map(),
      }
      sessions.set(session, state)
    }
    for (const event of session.snapshotEvents(state.offset)) {
      applyRecord(state, event)
      state.offset = event.seq + 1
    }
    return state
  }

  function isPending(state, id) {
    return !state.consumed.has(id) && state.receipts.has(id) && state.receipts.get(id) === state.insertions.get(id)?.seq
  }

  return {
    read, isPending,
    receive(session, id, update) {
      const state = read(session)
      const insertion = state.insertions.get(id)
      if (!insertion || state.consumed.has(id) || isPending(state, id)) return false
      if (state.receipts.has(id) && !update) return false
      if (update && (!state.receipts.has(id) || state.receipts.get(id) !== insertion.previous)) return false
      appendRecord(session, receiptType, { id, splice: insertion.seq })
      state.live.add(id)
      return true
    },
    recordStep(session, { claimed, excluded, ownerTurn }) {
      if (!claimed.length && !excluded.length && ownerTurn === undefined) return
      appendRecord(session, stepType, { claimed, excluded, ...(ownerTurn === undefined ? {} : { ownerTurn }) })
    },
  }
}
