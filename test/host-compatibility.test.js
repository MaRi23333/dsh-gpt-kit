import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import test from 'node:test'

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url)))
const locked = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url))).packages['']

test('DSH host peers are optional and accept any host version', () => {
  assert.equal(manifest.engines.dsh, undefined)
  assert.equal(manifest.peerDependencies['@deepseek-ai/cordis'], '^4.1.0')
  assert.equal(manifest.peerDependencies['@deepseek-ai/schemastery'], '^3.19.0')
  assert.equal(manifest.peerDependenciesMeta['@deepseek-ai/cordis'].optional, true)
  assert.equal(manifest.peerDependenciesMeta['@deepseek-ai/schemastery'].optional, true)
  assert.equal(locked.version, manifest.version)
  assert.equal(locked.peerDependencies['@deepseek-ai/cordis'], '^4.1.0')
  assert.equal(locked.peerDependencies['@deepseek-ai/schemastery'], '^3.19.0')
  assert.deepEqual(locked.peerDependencies, manifest.peerDependencies)
  assert.deepEqual(locked.peerDependenciesMeta, manifest.peerDependenciesMeta)
  const peers = Object.keys(manifest.peerDependencies).filter(name => name.startsWith('@deepseek-ai/dsh-'))
  for (const name of ['dsh-session', 'dsh-session-store']) assert.ok(peers.includes('@deepseek-ai/' + name))
  for (const peer of peers) {
    assert.equal(manifest.peerDependenciesMeta[peer].optional, true)
    assert.equal(manifest.peerDependencies[peer], '*')
  }
  assert.ok(!manifest.dsh.client.inject.includes('@deepseek-ai/dsh-client-runtime'))
})

for (const mode of ['split-colon', 'split-dot', 'legacy', 'missing authentication']) {
  test('owner receipts require local admission with ' + mode, async () => {
    const split = mode !== 'legacy'
    const missingAuthentication = mode === 'missing authentication'
    const authKey = mode === 'split-colon' ? 'connection:authentication'
      : mode === 'split-dot' ? 'connection.authentication' : undefined
    const available = new Set()
    if (mode === 'split-colon') {
      available.add('connection:authentication')
      available.add('connection.authentication')
    }
    if (mode === 'split-dot') available.add('connection.authentication')
    const writer = 'export function appendPluginRecord(session, type, data) { session.records.push({ type, data }) }'
    const modules = {
      cordis: 'export const symbols = { original: Symbol(), caller: Symbol() }',
      'dsh-agent-loop': 'export class AgentLoop {}',
      'dsh-compaction-basic': 'export class BasicCompactionEngine {}',
      'dsh-command-compact': 'export function apply() {}',
      'dsh-session-title-all-prompts-llm': 'export function apply() {}',
      'dsh-session-title-first-prompt-llm': 'export function apply() {}',
      'dsh-llm': 'export function isAgentLoopRequest() { return true }',
      'dsh-session': split ? 'export {}' : writer,
      ...(split ? { 'dsh-session-store': writer } : {}),
    }
    const hooks = registerHooks({
      resolve(specifier, context, next) {
        if (!specifier.startsWith('@deepseek-ai/')) return next(specifier, context)
        const code = modules[specifier.split('/')[1]]
        assert.ok(code && manifest.peerDependencies[specifier], specifier)
        return { shortCircuit: true, url: 'data:text/javascript,' + encodeURIComponent(code) }
      },
    })
    try {
      const { registerRequestOrigin, unauthorizedSource } = await import('../src/origin.js?mode=' + mode)
      const { symbols } = await import('@deepseek-ai/cordis')
      const { AgentLoop } = await import('@deepseek-ai/dsh-agent-loop')
      const handlers = {}
      const on = (key, handler) => { handlers[key] = handler }
      let kind = 'guest'
      const connection = { admit() {
        if (missingAuthentication) throw new Error('connection.authentication is unavailable')
        return { peer: { principal: { kind } } }
      } }
      const message = { id: 'test', source: { kind: 'user', rpcId: 'request' } }
      const session = { records: [], snapshotEvents: () => [{ seq: 0, type: 'agent/inbox/spliced', data: { inserted: [message] } }] }
      const agent = { session, model: { current: () => undefined }, inbox: { nextTurn: [], nextStep: [] } }
      registerRequestOrigin({
        on, connection: split ? undefined : connection,
        sessions: new Map([['session', session]]),
        get: name => available.has(name) ? {} : undefined,
        inject(names, callback) {
          assert.ok(authKey, 'inject only when an authentication service exists')
          assert.deepEqual(names, [authKey])
          callback({ on, connection })
        },
      }, unauthorizedSource)
      const submit = remoteAddress => handlers['connection/request']({
        url: '/api/session/prompt', method: 'POST', headers: { host: 'localhost' },
        socket: { localAddress: '127.0.0.1', remoteAddress },
      }, {}, () => {
        handlers['agent/inbox/inserted']({ agent, message })
        return 'downstream'
      })
      const ownerReceipts = () => session.records.filter(record => record.type === 'plugin:dsh-gpt-kit/owner-receipt')
      assert.equal(await submit('127.0.0.1'), 'downstream')
      assert.deepEqual(session.records, [])
      // Explicit share-viewer principal on loopback must never mint an owner receipt.
      kind = 'share-viewer'
      assert.equal(await submit('127.0.0.1'), 'downstream')
      assert.deepEqual(session.records, [])
      const deniedSignal = new AbortController().signal
      handlers['agent/pre-step']({ agent, messages: [message], turn: 1, signal: deniedSignal }, () => {})
      const nativeProducer = { [symbols.caller]: { fiber: { runtime: { callback: AgentLoop } } } }
      const deniedStream = handlers['llm/stream'].call({ [symbols.original]: nativeProducer },
        { provider: 'chatgpt-plan', sessionId: 'session', signal: deniedSignal }, () => assert.fail('dispatched unauthorized request'))
      const denied = await deniedStream.next()
      assert.equal(denied.value.code, 'REQUEST_SOURCE_NOT_AUTHORIZED')
      assert.deepEqual(ownerReceipts(), [])
      if (missingAuthentication) return
      kind = 'owner'
      assert.equal(await submit('192.0.2.1'), 'downstream')
      assert.deepEqual(ownerReceipts(), [])
      assert.equal(await submit('127.0.0.1'), 'downstream')
      assert.deepEqual(ownerReceipts(), [{ type: 'plugin:dsh-gpt-kit/owner-receipt', data: { id: 'test', splice: 0 } }])
    } finally {
      hooks.deregister()
    }
  })
}
