import assert from 'node:assert/strict'
import test from 'node:test'
import { createOriginLedger, isExternalInput, isInteractiveInput, isOwnerSubagentNotice } from '../src/origin-ledger.js'

function journal(seed = []) {
  const events = [...seed]
  return {
    snapshotEvents(offset = 0) { return events.slice(offset) },
    add(type, data, ignorable) { events.push({ type, data, seq: events.length, ignorable }) },
    insert(id) { this.add('agent/inbox/spliced', { inserted: [{ id }] }) },
  }
}

const ledger = () => createOriginLedger((session, type, data) => session.add(type, data, true))

test('owner proof follows the exact insertion across restore and fork', () => {
  const original = journal()
  const origin = ledger()
  original.insert('owner-prompt')
  const cutoff = original.snapshotEvents()
  assert.equal(origin.receive(original, 'owner-prompt', false), true)
  const loaded = journal(original.snapshotEvents())
  const reloaded = ledger()
  assert.equal(reloaded.isPending(reloaded.read(loaded), 'owner-prompt'), true)
  assert.equal(reloaded.read(loaded).live.size, 0)
  assert.equal(reloaded.isPending(reloaded.read(journal(cutoff)), 'owner-prompt'), false)

  reloaded.recordStep(loaded, { claimed: ['owner-prompt'], excluded: [], ownerTurn: 1 })
  loaded.insert('owner-prompt')
  assert.equal(reloaded.isPending(reloaded.read(loaded), 'owner-prompt'), false)
  assert.equal(reloaded.receive(loaded, 'owner-prompt', true), false)
})

test('only an authenticated update of the last proved insertion inherits an owner receipt', () => {
  const session = journal()
  const origin = ledger()
  session.insert('owned')
  origin.receive(session, 'owned', false)
  session.insert('owned')
  assert.equal(origin.isPending(origin.read(session), 'owned'), false)
  assert.equal(origin.receive(session, 'owned', true), true)
  session.insert('owned')
  session.insert('owned')
  assert.equal(origin.receive(session, 'owned', true), false)
  session.insert('unproved')
  assert.equal(origin.receive(session, 'unproved', true), false)
})

test('owner jobs are linked to a currently executing tool call in the same journal', () => {
  const session = journal()
  const origin = ledger()
  origin.recordStep(session, { claimed: [], excluded: ['foreign'], ownerTurn: 1 })
  session.add('tool/call', { turn: 1, callId: 'owner-tool' })
  session.add('job/registered', { jobId: 'owned-job', toolCall: { callId: 'owner-tool' } })
  session.add('tool/result', { message: { toolCallId: 'owner-tool' } })
  session.add('job/registered', { jobId: 'orphan', toolCall: { callId: 'owner-tool' } })
  session.add('job/settled', { jobId: 'orphan', cause: 'producer' })
  session.add('job/settled', { jobId: 'owned-job', cause: 'producer' })
  const state = ledger().read(journal(session.snapshotEvents()))
  assert.deepEqual([...state.ownerJobs], [['owned-job', true]])
  assert.deepEqual([...state.excluded], ['foreign'])
})

test('interactive and external triggers differ from passive host context', () => {
  assert.equal(isExternalInput({ kind: 'user', principal: { kind: 'guest' } }), true)
  assert.equal(isExternalInput({ kind: 'schedule' }), true)
  assert.equal(isInteractiveInput({ kind: 'user' }), true)
  assert.equal(isInteractiveInput({ kind: 'user-question-reply' }), true)
  for (const kind of ['working-directory', 'agent-instructions', 'user-approval', 'new-native-context']) {
    assert.equal(isExternalInput({ kind }), false)
    assert.equal(isInteractiveInput({ kind }), false)
  }
})

test('jobs registered by a PTC leaf inherit only its live recorded owner root', () => {
  const session = journal()
  const origin = ledger()
  origin.recordStep(session, { claimed: [], excluded: [], ownerTurn: 1 })
  session.add('tool/call', { turn: 1, callId: 'root' })
  session.add('tool/ptc-dispatch-start', { rootCallId: 'root', subCallId: 'leaf' })
  session.add('job/registered', { jobId: 'leaf-job', toolCall: { rootCallId: 'root', callId: 'leaf' } })
  session.add('job/registered', { jobId: 'wrong-leaf', toolCall: { rootCallId: 'root', callId: 'unrelated' } })
  session.add('job/registered', { jobId: 'wrong-root', toolCall: { rootCallId: 'other', callId: 'leaf' } })
  session.add('tool/ptc-dispatch', { rootCallId: 'root', subCallId: 'leaf' })
  session.add('job/registered', { jobId: 'late-leaf', toolCall: { rootCallId: 'root', callId: 'leaf' } })
  session.add('job/settled', { jobId: 'leaf-job', cause: 'producer' })
  assert.deepEqual([...ledger().read(journal(session.snapshotEvents())).ownerJobs], [['leaf-job', true]])
})

test('an idle settlement can use a direct child catalog entry from an earlier owner turn', () => {
  const session = journal()
  const origin = ledger()
  const notice = (id, senderSessionId) => ({ id, source: { kind: 'subagent-settled', form: 'notice', senderSessionId } })
  const insert = (...inserted) => session.add('agent/inbox/spliced', { inserted })
  session.add('turn/start', { turn: 1 })
  origin.recordStep(session, { claimed: [], excluded: [], ownerTurn: 1 })
  const early = notice('early', 'owner-child')
  insert(early)
  session.add('subagent/catalog', { version: 3, childId: 'owner-child' })
  session.add('turn/end', { turn: 1 })
  session.add('subagent/catalog', { version: 3, childId: 'idle-child' })

  const settled = notice('settled', 'owner-child')
  const foreign = notice('outside-owner-turn', 'idle-child')
  const forged = notice('unrelated', 'another-parent-child')
  insert(settled, foreign, forged)
  session.add('user/message', settled)
  const oldParent = journal(session.snapshotEvents())
  const restored = ledger().read(oldParent)
  assert.ok(isOwnerSubagentNotice(settled, restored))
  assert.equal(restored.ownerChildNotices.get(settled.id).event.data, settled)
  for (const unverified of [early, foreign, forged]) assert.equal(isOwnerSubagentNotice(unverified, restored), false)

  const fork = journal(session.snapshotEvents())
  fork.inheritedEventCount = fork.snapshotEvents().length
  const crossParent = notice('new-on-fork', 'owner-child')
  fork.add('agent/inbox/spliced', { inserted: [crossParent] })
  const forkState = ledger().read(fork)
  assert.ok(isOwnerSubagentNotice(settled, forkState))
  assert.equal(isOwnerSubagentNotice(crossParent, forkState), false)
})
