import { randomUUID } from 'node:crypto'
import { SiwcError } from './http.js'

const defaults = Object.freeze({ automaticTitles: false, proxy: '' })
const emptyUsage = Object.freeze({ calls: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 })
const usageFields = Object.keys(emptyUsage)
const recentDays = 7
const dayMilliseconds = 86_400_000
const settingKeys = new Set(Object.keys(defaults))
const limitCode = 'subscription_sharing_usage_limit_exceeded'
const forbiddenNicknameCharacters = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\p{Bidi_Control}]/u

function localDay(time) {
  const date = new Date(time)
  // Index the local calendar date independently of daylight saving changes.
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / dayMilliseconds
}

function sumUsage(...samples) {
  const total = { ...emptyUsage }
  for (const sample of samples) {
    if (!sample) continue
    for (const field of usageFields) total[field] += sample[field] ?? 0
    if (sample.updatedAt > (total.updatedAt ?? 0)) total.updatedAt = sample.updatedAt
  }
  return total
}

function undatedUsageTime(saved) {
  return saved.lastUndatedAt ?? (saved.daily ? undefined : saved.updatedAt)
}

function proxyUrl(value) {
  if (typeof value !== 'string' || value.length > 500) return
  if (!value.trim()) return ''
  try {
    const url = new URL(value)
    if (!['http:', 'https:'].includes(url.protocol) || !url.hostname || url.username || url.password ||
        url.pathname !== '/' || url.search || url.hash) return
    return url.origin
  } catch { /* Return an invalid value to the settings validator. */ }
}

function document(record) {
  if (!record) return { settings: { ...defaults }, usage: {}, hiddenModels: {}, nicknames: {}, welcomeSeen: false }
  if (record.kind !== 'grant' || record.payload?.version !== 1) {
    throw new SiwcError('INVALID_SETTINGS_RECORD', 'Could not read the saved ChatGPT settings.')
  }
  const saved = Object.fromEntries(Object.entries(record.payload.settings ?? {}).filter(([key]) => settingKeys.has(key)))
  return {
    settings: { ...defaults, ...saved }, usage: { ...record.payload.usage },
    hiddenModels: { ...record.payload.hiddenModels }, nicknames: { ...record.payload.nicknames },
    welcomeSeen: record.payload.welcomeSeen === true,
  }
}

export class LocalSettings {
  constructor(credentials, key) {
    this.credentials = credentials
    this.key = key
    this.paused = new Map()
    this.pauseOrder = 0
  }

  async read() {
    return document(await this.credentials.readRecord(this.key))
  }

  async change(update) {
    return this.credentials.modifyRecord(this.key, async current => {
      const data = document(current)
      if (await update(data) === false) return undefined
      return { kind: 'grant', payload: { version: 1, ...data } }
    })
  }

  async configure(patch) {
    if (!patch || typeof patch !== 'object' || Array.isArray(patch) ||
        Object.keys(patch).some(key => !settingKeys.has(key))) {
      throw new SiwcError('INVALID_SETTINGS', 'Check the ChatGPT settings and try again.')
    }
    const checked = {}
    for (const [name, value] of Object.entries(patch)) {
      const validated = name === 'proxy' ? proxyUrl(value) : typeof value === 'boolean' ? value : undefined
      if (validated === undefined) throw new SiwcError(name === 'proxy' ? 'INVALID_PROXY' : 'INVALID_SETTINGS', 'Check the ChatGPT settings and try again.')
      checked[name] = validated
    }
    await this.change(data => Object.assign(data.settings, checked))
  }

  hiddenModels(data, registrationId) {
    const saved = data.hiddenModels[registrationId]
    return new Set(Array.isArray(saved) ? saved : [])
  }

  async setModelVisibility(registrationId, modelId, visible, assertCurrent) {
    await this.change(async data => {
      await assertCurrent()
      const hidden = this.hiddenModels(data, registrationId)
      if (visible) hidden.delete(modelId)
      else hidden.add(modelId)
      if (hidden.size) data.hiddenModels[registrationId] = [...hidden]
      else delete data.hiddenModels[registrationId]
    })
  }

  async setNickname(id, nickname, assertCurrent) {
    if (typeof nickname !== 'string' || forbiddenNicknameCharacters.test(nickname) || nickname.trim().length > 48) {
      throw new SiwcError('INVALID_NICKNAME', 'Enter an account nickname of up to 48 characters on one line.')
    }
    const value = nickname.trim()
    await this.change(async data => {
      await assertCurrent()
      if (data.nicknames[id] === (value || undefined)) return false
      if (value) data.nicknames[id] = value
      else delete data.nicknames[id]
    })
  }

  async assertAvailable(id) {
    const saved = (await this.read()).usage[id]
    if (this.isPaused(id, saved)) {
      const error = new SiwcError(limitCode, 'ChatGPT plan usage is paused. Check ChatGPT Settings → Usage and resume here when ready.', { status: 429 })
      error.localPause = true
      throw error
    }
    return this.pauseCheckpoint(saved)
  }

  pauseCheckpoint(saved) {
    return { resumeId: saved?.resumeId, order: ++this.pauseOrder }
  }

  isPaused(id, saved) {
    const unsaved = this.paused.get(id)
    return Boolean(saved?.limitedAt || (unsaved && unsaved.resumeId === saved?.resumeId))
  }

  async limit(id, isCurrent = () => true, checkpoint) {
    const pause = checkpoint ?? this.pauseCheckpoint((await this.read()).usage[id])
    let retainFallback = true
    try {
      await this.change(async data => {
        const saved = data.usage[id]
        // A late limit response must respect any resume after its request started.
        if (saved?.resumeId !== pause.resumeId || saved?.limitedAt || !await isCurrent()) {
          retainFallback = false
          return false
        }
        data.usage[id] = { ...saved, limitedAt: Date.now() }
      })
    } catch (error) {
      // A late failed write cannot replace the fallback from a newer request.
      if (retainFallback && pause.order > (this.paused.get(id)?.order ?? 0)) {
        this.paused.set(id, pause)
      }
      throw error
    }
  }

  async resume(id, assertCurrent = () => {}) {
    const paused = this.paused.get(id)
    await this.change(async data => {
      await assertCurrent()
      const { limitedAt, ...saved } = data.usage[id] ?? {}
      // An explicit resume also clears pauses that another process could not save.
      data.usage[id] = { ...saved, resumeId: randomUUID() }
    })
    if (this.paused.get(id) === paused) this.paused.delete(id)
  }

  async record(id, usage, isCurrent = () => true) {
    const updatedAt = Date.now()
    const day = localDay(updatedAt)
    await this.change(async data => {
      if (!await isCurrent()) return false
      const current = data.usage[id] ?? {}
      const sample = { ...usage, calls: 1, updatedAt }
      const oldestDay = day - (recentDays - 1)
      const daily = Object.fromEntries(Object.entries(current.daily ?? {}).filter(([date]) => Number(date) >= oldestDay))
      daily[day] = sumUsage(daily[day], sample)
      const lastUndatedAt = undatedUsageTime(current)
      data.usage[id] = {
        ...current, ...sumUsage(current, sample), daily,
        ...(lastUndatedAt === undefined ? {} : { lastUndatedAt }),
      }
    })
  }

  async removeRegistration(id) {
    await this.change(data => {
      if (!Object.hasOwn(data.usage, id) && !Object.hasOwn(data.hiddenModels, id) && !Object.hasOwn(data.nicknames, id)) return false
      delete data.usage[id]
      delete data.hiddenModels[id]
      delete data.nicknames[id]
    })
    this.paused.delete(id)
  }

  async acknowledgeWelcome(enableAutomaticTitles = false) {
    await this.change(data => {
      if (enableAutomaticTitles) data.settings.automaticTitles = true
      data.welcomeSeen = true
    })
  }

  usageView(data, id) {
    const saved = data.usage[id] ?? {}
    const day = localDay(Date.now())
    const firstDay = day - (recentDays - 1)
    const days = Array.from({ length: recentDays }, (_, offset) => saved.daily?.[firstDay + offset])
    const lastUndatedAt = undatedUsageTime(saved)
    const includesUndated = start => lastUndatedAt !== undefined && localDay(lastUndatedAt) >= start
    return {
      ...sumUsage(saved), limitedAt: saved.limitedAt, paused: this.isPaused(id, saved),
      today: { ...sumUsage(days.at(-1)), partial: includesUndated(day) },
      week: { ...sumUsage(...days), partial: includesUndated(firstDay) },
      daily: days.map((usage, offset) => ({
        date: new Date((firstDay + offset) * dayMilliseconds).toISOString().slice(0, 10),
        usage: usage ? sumUsage(usage) : null,
      })),
    }
  }
}
