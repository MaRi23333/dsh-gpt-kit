import { sanitizeCatalogEntries } from './models.js'

const catalogVersion = 1
const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype'])

function catalogsOf(record) {
  if (record?.kind !== 'grant' || record.payload?.version !== catalogVersion) return
  const catalogs = record.payload.catalogs
  if (!catalogs || typeof catalogs !== 'object' || Array.isArray(catalogs)) return
  return catalogs
}

function validRegistrationId(value) {
  return typeof value === 'string' && Boolean(value) && !forbiddenKeys.has(value)
}

export class CatalogStore {
  constructor(credentials, key, canSave = async () => true) {
    this.credentials = credentials
    this.key = key
    this.canSave = canSave
  }

  async read(registrationId, connectionId) {
    try {
      if (!validRegistrationId(registrationId) || typeof connectionId !== 'string' || !connectionId) return
      const catalogs = catalogsOf(await this.credentials.readRecord(this.key))
      if (!catalogs || !Object.hasOwn(catalogs, registrationId)) return
      const entry = catalogs[registrationId]
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return
      if (entry.connectionId !== connectionId || !Number.isFinite(entry.updatedAt)) return
      const entries = sanitizeCatalogEntries(entry.models)
      if (!entries.length) return
      return { updatedAt: entry.updatedAt, entries }
    } catch {
      return
    }
  }

  async save(registrationId, connectionId, entries, updatedAt = Date.now()) {
    if (!validRegistrationId(registrationId) || typeof connectionId !== 'string' || !connectionId ||
        !Number.isFinite(updatedAt) || !Array.isArray(entries)) return
    const models = sanitizeCatalogEntries(entries)
    if (!models.length && entries.length > 0) return
    try {
      await this.credentials.modifyRecord(this.key, async current => {
        let allowed = false
        try { allowed = Boolean(await this.canSave(registrationId, connectionId)) } catch { return undefined }
        if (!allowed) return undefined
        const catalogs = catalogsOf(current) ?? {}
        if (!models.length) {
          if (!Object.hasOwn(catalogs, registrationId)) return undefined
          const { [registrationId]: _removed, ...rest } = catalogs
          return { kind: 'grant', payload: { version: catalogVersion, catalogs: rest } }
        }
        return {
          kind: 'grant',
          payload: {
            version: catalogVersion,
            catalogs: { ...catalogs, [registrationId]: { connectionId, updatedAt, models } },
          },
        }
      })
    } catch {
      // Catalog persistence is best-effort and must never affect account state.
    }
  }

  async remove(registrationId) {
    if (!validRegistrationId(registrationId)) return
    try {
      await this.credentials.modifyRecord(this.key, current => {
        const catalogs = catalogsOf(current)
        if (!catalogs || !Object.hasOwn(catalogs, registrationId)) return undefined
        const { [registrationId]: _removed, ...rest } = catalogs
        return { kind: 'grant', payload: { version: catalogVersion, catalogs: rest } }
      })
    } catch {
      // Catalog removal is best-effort and degrades on corrupted records.
    }
  }
}
