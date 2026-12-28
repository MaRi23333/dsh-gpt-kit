// Installed only inside the disposable host profile created by host-smoke.mjs.
import { randomUUID } from 'node:crypto'

export const name = 'gpt-kit-fixture'
export const inject = ['connection', 'llm', 'clientModules', 'credentials']

export function apply(ctx) {
  const model = 'gpt-6.2-sol'
  const provider = 'chatgpt-plan'
  const attempts = []
  const first = new Map()
  let initialized = false
  let viewerStatuses
  const account = { connectionId: randomUUID(), registrationId: randomUUID(), tokens: { access: 'synthetic' } }
  async function mock(url, options) {
    if (url === 'https://api.openai.com/v1/models') {
      return Response.json({ models: [{ slug: model, visibility: 'list', context_window: 102400, input_modalities: ['text', 'image'] }] })
    }
    if (url !== 'https://api.openai.com/v1/responses') throw new Error('Unexpected endpoint')
    const body = JSON.parse(options.body)
    const prompt = !body.tools ? 'title' : body.tool_choice === 'none' ? 'compact' : body.input.findLast(item => item.role === 'user' &&
      item.content.some(block => block.text?.startsWith('fixture-')))?.content.find(block => block.text?.startsWith('fixture-'))?.text
    const prior = first.has(prompt)
    if (!prior) first.set(prompt, body)
    const initial = first.get(prompt)
    const hasImage = body.input.some(item => item.role === 'user' && Array.isArray(item.content) &&
      item.content.some(block => block.type === 'input_image' && typeof block.image_url === 'string' &&
        block.image_url.startsWith('data:image/png;base64,')))
    attempts.push({ prompt, key: body.prompt_cache_key, model: body.model, stream: body.stream, hasImage,
      sameInput: JSON.stringify(initial.input) === JSON.stringify(body.input),
      sameTools: JSON.stringify(initial.tools) === JSON.stringify(body.tools),
      sameKey: Boolean(body.prompt_cache_key && initial.prompt_cache_key === body.prompt_cache_key &&
        options.headers.session_id === body.prompt_cache_key), capped: 'max_output_tokens' in body })
    if (prompt === 'fixture-503' && !prior) return Response.json({}, { status: 503 })
    if (prompt === 'fixture-429') return Response.json({}, { status: 429 })
    const text = 'Synthetic answer'
    const output = [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] }]
    const events = [{ type: 'response.output_text.delta', output_index: 0, content_index: 0, delta: text }]
    if (prompt !== 'fixture-interrupted' || prior) events.push({ type: 'response.completed', response: { status: 'completed', output } })
    return new Response(events.map(event => 'data: ' + JSON.stringify(event) + '\n\n').join(''),
      { headers: { 'content-type': 'text/event-stream' } })
  }
  async function checkViewer() {
    if (typeof ctx.connection.createPeer !== 'function' ||
        typeof ctx.connection.createSharedFetchHandler !== 'function') return undefined
    const viewer = ctx.connection.createPeer({ principal: { kind: 'share-viewer' }, interactions: 'none' })
    try {
      const shared = ctx.connection.createSharedFetchHandler('/api')
      const status = await shared.fetch(new Request('http://127.0.0.1/api/dsh-gpt-kit/status'), viewer)
      const action = await shared.fetch(new Request('http://127.0.0.1/api/dsh-gpt-kit/action', {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-dsh-gpt-kit': 'settings' },
        body: JSON.stringify({ action: 'cancel' }),
      }), viewer)
      return [status.status, action.status]
    } finally {
      await viewer.dispose?.()
    }
  }
  async function verifyColdHydration(adapter) {
    const record = await ctx.credentials.readRecord('dsh-gpt-kit/catalog')
    const catalogs = record?.kind === 'grant' && record.payload?.version === 1 ? record.payload.catalogs : undefined
    const entry = catalogs && typeof catalogs === 'object' && Object.hasOwn(catalogs, account.registrationId)
      ? catalogs[account.registrationId] : undefined
    const serialized = JSON.stringify(record ?? null)
    const catalogSanitized = entry?.connectionId === account.connectionId &&
      Array.isArray(entry.models) && entry.models.some(item => item.id === model) &&
      !serialized.includes('synthetic') && !serialized.includes('tokens') && !serialized.includes('email')
    adapter.catalog.saved = undefined
    adapter.catalog.fetcher = async () => { throw new Error('offline catalog hydration attempted network access') }
    let coldHydrated = false
    try {
      await adapter.hydrateCatalog(account)
      const cached = adapter.catalog.cached(account.connectionId)
      coldHydrated = cached?.models.has(model) === true && cached?.hydrated === true
    } finally {
      adapter.catalog.fetcher = mock
    }
    return { coldHydrated, catalogSanitized }
  }
  ctx.connection.fetch.register({
    path: '/api/gpt-kit-fixture', methods: ['POST'], requestBody: 'buffered',
    async fetch(request) {
      const adapter = ctx.llm.registration(provider).adapter
      const body = await request.json()
      if (!initialized) {
        initialized = true
        adapter.fetcher = adapter.catalog.fetcher = mock
        adapter.catalog.store.canSave = async (id, connId) => id === account.registrationId && connId === account.connectionId
        adapter.accounts = {
          catalogAccount: async () => account, access: async () => account,
          requestSignal: async () => new AbortController().signal,
          ensureRevision() {}, isCurrentRegistration: async () => true,
        }
        await adapter.local.acknowledgeWelcome(true)
        await adapter.listModels()
        await adapter.catalog.read(account, undefined, true)
        viewerStatuses = await checkViewer()
      }
      let coldHydrated
      let catalogSanitized
      if (body.verifyColdHydration) ({ coldHydrated, catalogSanitized } = await verifyColdHydration(adapter))
      const { sessionId } = body
      const codes = []
      if (sessionId) {
        const options = { provider, model, sessionId, signal: request.signal, messages: [] }
        for (const run of [() => ctx.llm.stream(options), () => ctx.llm.adapterStream(options), () => adapter.stream(options)]) {
          for await (const chunk of run()) if (chunk.type === 'finish') codes.push(chunk.reason.failure?.code)
        }
      }
      const { entries } = ctx.clientModules.graph()
      const client = entries.find(row => row.id === 'dsh-gpt-kit')
      const ready = client?.inject?.every(id => entries.some(row => row.id === id))
      return Response.json({ attempts, codes, ready, viewerStatuses, coldHydrated, catalogSanitized })
    },
  })
}
