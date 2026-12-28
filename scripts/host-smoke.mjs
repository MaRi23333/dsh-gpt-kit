import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cp, mkdir, mkdtemp, readdir, readFile, symlink, unlink, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

assert(process.argv[2], 'Pass the Windows DSH installation directory')
const install = resolve(process.argv[2])
const root = resolve(import.meta.dirname, '..')
const run = await mkdtemp(join(root, 'node_modules', '.gpt-smoke-'))
const profile = join(run, 'profiles/gpt-smoke')
const fixture = join(profile, 'node_modules/gpt-kit-fixture')
const slot = join(profile, 'node_modules/dsh-gpt-kit')
const linked = process.argv.includes('--link')
const plugin = linked ? join(run, 'source') : slot
const sessions = join(run, 'sessions')
await mkdir(fixture, { recursive: true })
await mkdir(sessions)
for (const file of ['package.json', 'src', 'cordis.patch.yml', 'node_modules/undici']) {
  await cp(join(root, file), join(plugin, file), { recursive: true })
}
await cp(join(import.meta.dirname, 'host-fixture.mjs'), join(fixture, 'index.mjs'))
await writeFile(join(fixture, 'package.json'), JSON.stringify({
  name: 'gpt-kit-fixture', version: '0.0.1', private: true, main: './index.mjs',
  dsh: { bundle: { patch: './cordis.patch.yml' } },
}))
await writeFile(join(fixture, 'cordis.patch.yml'), '- insert:\n    - id: gpt-kit-fixture\n      name: gpt-kit-fixture\n')
const bundles = ['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app', 'dsh-gpt-kit', 'gpt-kit-fixture']
await writeFile(join(profile, 'package.json'), JSON.stringify({ name: 'dsh-profile-gpt-smoke', private: true, dsh: { profile: { bundles } } }))
await writeFile(join(profile, 'cordis.yml'), '[]\n')
await writeFile(join(profile, 'cordis.patch.yml'), JSON.stringify([
  { id: 'credentials', config: { path: join(run, 'credentials.yaml') } },
  { id: 'session-persistence-jsonl', config: { root: sessions, compression: 'none' } },
  { id: 'workspace-controller', config: { documentsDirectory: run } },
  { id: 'compaction-basic', config: { retainTokens: 1 } },
  { id: 'agent-default-model', config: { provider: 'chatgpt-plan', model: 'gpt-6.2-sol' } },
]))
if (linked) await symlink(plugin, slot, 'junction')
const { SystemRoot, PATH, ComSpec } = process.env
const host = spawn(join(install, 'DeepSeek Harness.exe'), [
  '--expose-internals', join(install, 'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js'),
  '--profile', 'gpt-smoke', '--host', '127.0.0.1', '--port', '0', '--no-open',
], { cwd: run, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: {
  SystemRoot, PATH, ComSpec, ELECTRON_RUN_AS_NODE: '1', DSH_HOME: run, DSH_AGENTS_HOME: join(run, 'agents'),
  USERPROFILE: run, HOME: run, APPDATA: run, LOCALAPPDATA: run, TEMP: run, TMP: run,
} })
let log = ''
for (const pipe of [host.stdout, host.stderr]) pipe.on('data', chunk => { log += chunk })
async function until(check, label) {
  for (let i = 0; i < 200 && host.exitCode === null; i++) {
    const value = await check()
    if (value) return value
    await wait(100)
  }
  throw new Error('Failed waiting for ' + label)
}
try {
  const url = await until(() => log.match(/http:\/\/127\.0\.0\.1:\d+[^\s\x1b]*[?&]token=[^\s\x1b]+/)?.[0], 'host startup')
  const { origin } = new URL(url)
  const handshake = await fetch(url, { redirect: 'manual' })
  assert.equal(handshake.status, 303)
  const cookie = handshake.headers.get('set-cookie').split(';')[0]
  async function api(path, body) {
    const response = await fetch(origin + '/api/' + path, {
      headers: { cookie, origin, connection: 'close', 'content-type': 'application/json' }, signal: AbortSignal.timeout(10000),
      method: body ? 'POST' : 'GET', body: JSON.stringify(body), redirect: 'error',
    })
    assert.equal(response.status, 200, path)
    return response.json()
  }
  async function rpc(method, request) {
    const args = method === 'commands/execute' ? request : request ? { request } : {}
    const reply = await api(method, { method, type: 'client-request', rpcId: randomUUID(), payload: { args } })
    assert.ok(reply.result && 'value' in reply.result, method + ' failed: ' + JSON.stringify(reply.error))
    return reply.result.value
  }
  assert.deepEqual((await api('dsh-gpt-kit/status')).registrations, [])
  assert.equal((await api('gpt-kit-fixture', {})).ready, true, 'client module and declared dependencies')
  await until(async () => (await rpc('models/catalog')).groups.some(group =>
    group.id === 'chatgpt-plan' && group.models.length > 0), 'model catalog')
  console.log('Client graph, empty settings and chatgpt-plan catalog available')
  const { sessionId } = await rpc('session/create', { cwd: run })
  assert.ok(sessionId)
  let turns = 0
  const redPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC'
  for (const [prompt, failure, content] of [
    ['fixture-normal'],
    ['fixture-503', 'HTTP_503'],
    ['fixture-interrupted', 'STREAM_INTERRUPTED'],
    ['fixture-429', 'HTTP_429'],
    ['fixture-image', undefined, [{ type: 'text', text: 'fixture-image' }, { type: 'image', mediaType: 'image/png', data: redPng }]],
  ]) {
    const sent = await rpc('session/prompt', { sessionId, requestId: randomUUID(), mode: 'queue', content: content ?? [{ type: 'text', text: prompt }] })
    assert.equal(sent.accepted, true)
    turns++
    const events = await until(async () => {
      for (const file of await readdir(sessions, { recursive: true })) {
        if (!file.endsWith('session.v4.jsonl')) continue
        const rows = (await readFile(join(sessions, file), 'utf8')).split('\n').slice(0, -1).map(line => JSON.parse(line))
        if (rows.filter(row => row.type === 'turn/end').length === turns) return rows
      }
    }, prompt)
    const { turn, reason } = events.findLast(row => row.type === 'turn/end').data
    assert.equal(events.filter(row => row.type === 'plugin:dsh-gpt-kit/owner-receipt' && row.ignorable).length, turns)
    assert.ok(events.some(row => row.type === 'plugin:dsh-gpt-kit/source-step' && row.data.ownerTurn === turn))
    const retry = failure && failure !== 'HTTP_429'
    assert.equal(reason.kind, failure === 'HTTP_429' ? 'error' : 'completed', JSON.stringify(reason))
    if (failure === 'HTTP_429') assert.equal(reason.error.code, failure)
    const retries = events.filter(row => row.type === 'llm/retry' && row.data.turn === turn)
    assert.deepEqual(retries.map(row => row.data.failure.code), retry ? [failure] : [])
    const attempts = (await api('gpt-kit-fixture', {})).attempts.filter(row => row.prompt === prompt)
    assert.equal(attempts.length, retry ? 2 : 1)
    assert.ok(attempts.every(row => row.stream && row.model === 'gpt-6.2-sol' && row.sameInput && row.sameKey && row.sameTools && !row.capped))
    assert.ok(attempts.every(row => row.hasImage === (prompt === 'fixture-image')))
    console.log(prompt, reason.kind, attempts.length)
  }
  const compact = await rpc('commands/execute', { agentId: sessionId, line: '/compact', submittedAttachments: [] })
  assert.ok(Number.isInteger(compact.result.sourceEventSeq), JSON.stringify(compact))
  const before = await api('gpt-kit-fixture', {})
  const direct = await api('gpt-kit-fixture', { sessionId })
  assert.deepEqual(direct.codes, Array(3).fill('REQUEST_SOURCE_NOT_AUTHORIZED'))
  assert.deepEqual(direct.attempts, before.attempts)
  const key = direct.attempts.find(row => row.prompt === 'fixture-normal').key
  assert.equal(direct.attempts.find(row => row.prompt === 'compact')?.key, key)
  const title = direct.attempts.find(row => row.prompt === 'title')
  assert.ok(title?.key && title.key !== key)
  assert.equal(direct.attempts.length, 9)
  console.log('Separate title key and manual compaction on the conversation key')
  console.log('All three direct calls rejected without dispatch')
  const cold = await api('gpt-kit-fixture', { verifyColdHydration: true })
  assert.equal(cold.coldHydrated, true, 'cold-start catalog hydration')
  assert.equal(cold.catalogSanitized, true, 'persisted catalog contains no secrets')
  assert.deepEqual(cold.viewerStatuses, [403, 403], 'share-viewer peers are denied settings routes')
  console.log('Persisted catalog cold hydration, sanitized record and share-viewer 403 enforcement')
} catch (error) {
  console.error(log.replace(/([?&]token=)[^\s&]+/g, '$1<redacted>').slice(-2400))
  throw error
} finally {
  if (host.exitCode === null) {
    const exited = new Promise(resolve => host.once('exit', resolve))
    host.kill()
    await exited
  }
  if (linked) await unlink(slot)
}
