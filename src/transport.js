import { fetch as proxyFetch, ProxyAgent } from 'undici'
import { issuer, SiwcError } from './http.js'

export function createTransport(local, attribution, rawFetch) {
  let proxy
  let dispatcher
  return {
    async request(endpoint, options) {
      const url = new URL(endpoint)
      if (![issuer, 'https://api.openai.com'].includes(url.origin) || url.username || url.password || url.hash) {
        throw new SiwcError('INVALID_OPENAI_ENDPOINT', 'ChatGPT credentials can only be sent to official OpenAI endpoints.')
      }
      const configured = (await local.read()).settings.proxy
      options.signal?.throwIfAborted()
      if (configured !== proxy) {
        const current = dispatcher
        dispatcher = configured ? new ProxyAgent(configured) : undefined
        proxy = configured
        void current?.close().catch(() => undefined)
      }
      // Use the same Undici release for both fetch and its proxy dispatcher.
      const send = rawFetch ?? (dispatcher ? proxyFetch : globalThis.fetch)
      return send(endpoint, {
        ...options, redirect: 'error', headers: { ...attribution(), ...options.headers },
        ...(dispatcher ? { dispatcher } : {}),
      })
    },
    close() { return dispatcher?.destroy() },
  }
}
