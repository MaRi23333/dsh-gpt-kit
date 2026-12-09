import assert from 'node:assert/strict'
import test from 'node:test'
import { SiwcError } from '../src/http.js'
import { ModelCatalog } from '../src/models.js'

const connection = { connectionId: 'synthetic-connection', tokens: { access: 'synthetic-access' } }
const flush = () => new Promise(resolve => setImmediate(resolve))
const modelResponse = () => Response.json({ models: [{ slug: 'synthetic-model', visibility: 'list' }] })

test('catalog discovery retries a temporary failure once and publishes recovered models', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const catalog = new ModelCatalog(modelResponse)
  t.after(() => catalog.close())
  let attempts = 0
  let announcements = 0
  async function load(target, signal) {
    if (++attempts === 1) throw new SiwcError('temporarily_unavailable', 'Synthetic outage', { status: 503 })
    await catalog.read(target, signal)
  }
  const announce = () => announcements++

  assert.equal(catalog.discover(connection, load, announce), undefined)
  await flush()
  t.mock.timers.tick(14_999)
  assert.equal(catalog.discover(connection, load, announce), undefined)
  assert.equal(attempts, 1)
  assert.equal(announcements, 0)
  t.mock.timers.tick(1)
  await flush()
  assert.deepEqual([...catalog.discover(connection, load, announce).keys()], ['synthetic-model'])
  assert.equal(attempts, 2)
  assert.equal(announcements, 1)
})

test('reopening the picker leaves an uncertain refresh parked until a successful explicit read', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const catalog = new ModelCatalog(modelResponse)
  t.after(() => catalog.close())
  let attempts = 0
  const load = () => {
    attempts++
    throw new SiwcError('CATALOG_REFRESH_DEFERRED', 'Synthetic uncertain rotation')
  }
  const announce = () => assert.fail('Deferred discovery announced a catalog')

  catalog.discover(connection, load, announce)
  t.mock.timers.tick(30_000)
  assert.equal(catalog.discover(connection, load, announce), undefined)
  assert.equal(attempts, 1)

  await catalog.read(connection, undefined, true)
  assert.deepEqual([...catalog.discover(connection, load, announce).keys()], ['synthetic-model'])
  catalog.cached(connection.connectionId).expiresAt = 0
  catalog.discover(connection, load, announce)
  assert.equal(attempts, 2)
})

test('credential changes cancel a pending retry or an outstanding catalog request', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const response = Promise.withResolvers()
  const catalog = new ModelCatalog(() => response.promise)
  t.after(() => catalog.close())
  let requestSignal
  let attempts = 0
  async function load(target, signal) {
    requestSignal = signal
    if (++attempts === 1) throw new SiwcError('HTTP_503', 'Synthetic outage', { status: 503 })
    await catalog.read(target, signal)
  }
  const announce = () => assert.fail('Obsolete discovery announced a catalog')

  catalog.discover(connection, load, announce)
  await flush()
  await catalog.reconcileDiscovery(async () => ({ connectionId: 'other-connection' }))
  assert.equal(requestSignal.aborted, true)
  t.mock.timers.tick(15_000)
  await flush()
  assert.equal(attempts, 1)

  catalog.discover(connection, load, announce)
  await catalog.reconcileDiscovery(async () => undefined)
  assert.equal(requestSignal.aborted, true)
  response.resolve(modelResponse())
  await flush()
  assert.equal(catalog.cached(connection.connectionId), undefined)
})
