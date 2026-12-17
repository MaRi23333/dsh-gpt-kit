import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import test from 'node:test'

const manifest = JSON.parse(await readFile(new URL('../package.json', import.meta.url)))
const locked = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url))).packages['']

test('DSH host peers are optional and accept any host version', () => {
  assert.equal(manifest.engines.dsh, undefined)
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

for (const mode of ['legacy', 'split', 'missing authentication']) {
  test('owner receipts require local admission with ' + mode, async () => {
    const split = mode !== 'legacy'
    const missingAuthentication = mode === 'missing authentication'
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
        on, connection: mode === 'split' ? undefined : connection,
        sessions: new Map([['session', session]]),
        get: name => mode === 'split' && name === 'connection.authentication' ? {} : undefined,
        inject(names, callback) {
          assert.equal(mode, 'split')
          assert.deepEqual(names, ['connection.authentication'])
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
      assert.equal(await submit('127.0.0.1'), 'downstream')
      if (missingAuthentication) {
        assert.deepEqual(session.records, [])
        const signal = new AbortController().signal
        handlers['agent/pre-step']({ agent, messages: [message], turn: 1, signal }, () => {})
        const nativeProducer = { [symbols.caller]: { fiber: { runtime: { callback: AgentLoop } } } }
        const stream = handlers['llm/stream'].call({ [symbols.original]: nativeProducer },
          { provider: 'chatgpt-plan', sessionId: 'session', signal }, () => assert.fail('dispatched unauthorized request'))
        const result = await stream.next()
        assert.equal(result.value.code, 'REQUEST_SOURCE_NOT_AUTHORIZED')
        return
      }
      kind = 'owner'
      await submit('192.0.2.1')
      assert.deepEqual(session.records, [])
      await submit('127.0.0.1')
      assert.deepEqual(session.records, [{ type: 'plugin:dsh-gpt-kit/owner-receipt', data: { id: 'test', splice: 0 } }])
    } finally {
      hooks.deregister()
    }
  })
}
