import { SiwcError } from './http.js'

const imageLimitBytes = 2 * 1024 * 1024
const target = Object.freeze({
  width: 2048,
  height: 2048,
  maxImageBytes: imageLimitBytes,
  imageTargetBytes: imageLimitBytes,
  maxBytes: imageLimitBytes,
})
const allowedMedia = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
const budget = 32 * 1024 * 1024
const maxImages = 24

function offload(count) {
  return new SiwcError('IMAGE_OFFLOAD_REQUIRED', 'Older attached images need to be offloaded so this ChatGPT request fits.', { offloadImages: count })
}

export async function projectImages(options, { model, attachments } = {}) {
  if (!options.messages.some(message => message.content.some(block => block.type === 'image'))) return options
  const urls = new Map()
  const retained = options.messages.flatMap(message => message.content.filter(block => block.type === 'image' && !block.offloaded))
  if (retained.length > maxImages && model?.inputModalities?.includes('image') && attachments) throw offload(retained.length - maxImages)
  const sizes = []
  let bytes = 0
  const messages = []
  for (const message of options.messages) {
    const content = []
    for (const block of message.content) {
      if (block.type !== 'image') {
        content.push(block)
        continue
      }
      if (block.offloaded) {
        content.push({ type: 'text', text: '[Attached image retained as a local file]' })
        continue
      }
      if (!model?.inputModalities?.includes('image') || !attachments || !['user', 'tool'].includes(message.role)) {
        throw new SiwcError('IMAGE_INPUT_UNAVAILABLE', 'This ChatGPT model cannot receive images. Choose an image-capable model.')
      }
      options.signal?.throwIfAborted()
      const id = block.attachment?.attachmentId
      let url = urls.get(id)
      if (url === undefined) {
        const projected = await attachments.readImageRequest(block.attachment, target, options.signal)
        if (!allowedMedia.has(projected.mediaType) || !(projected.data instanceof Uint8Array) || !projected.data.byteLength) {
          throw new SiwcError('INVALID_IMAGE', 'Could not prepare a supported ChatGPT image.')
        }
        if (projected.data.byteLength > 12 * 1024 * 1024) throw new SiwcError('IMAGE_TOO_LARGE', 'An attached image exceeds the ChatGPT request size.')
        url = `data:${projected.mediaType};base64,${Buffer.from(projected.data).toString('base64')}`
        if (typeof id === 'string' && id.length > 0) urls.set(id, url)
      }
      sizes.push(url.length)
      bytes += url.length
      if (bytes > budget) {
        let oldest = 0
        while (bytes > budget) bytes -= sizes[oldest++]
        throw offload(oldest)
      }
      content.push({ type: 'image', requestUrl: url })
    }
    messages.push({ ...message, content })
  }
  return { ...options, messages }
}
