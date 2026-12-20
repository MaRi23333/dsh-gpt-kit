import { randomUUID } from 'node:crypto'
import { SiwcError } from './http.js'
import { authorizeInBrowser, isTerminalRefreshError, planScope, refreshAuthorization, revokeAuthorization } from './oauth.js'
import { windowsProtection } from './protected-data.js'

const vaultFormat = 'siwc-windows-registrations-v2'
const idPattern = /^[a-f0-9-]{36}$/i
const minimumLifetimeMs = 60_000
const revocationTimeoutMs = 65_000
const revocationLeaseMs = 75_000

export function tokenNeedsRefresh(account, now = Date.now()) {
  return Number.isFinite(account?.tokens?.expiresAt) && account.tokens.expiresAt <= now + minimumLifetimeMs
}

function accountChanged() {
  return new SiwcError('ACCOUNT_CHANGED', 'The ChatGPT connection changed. Select the intended account and try again.')
}

function reauthorizationRequired() {
  return new SiwcError('REAUTH_REQUIRED', 'Sign in again to use the ChatGPT plan.')
}

function invalidRecord() {
  return new SiwcError('INVALID_CREDENTIAL_RECORD', 'The saved ChatGPT account could not be read.')
}

function assertRevocationAvailable(account) {
  if (account.revocation?.attempt?.expiresAt > Date.now()) {
    throw new SiwcError('REVOCATION_BUSY', 'ChatGPT authorization is already being revoked. Wait and try again.', { status: 409 })
  }
}

function validPendingRevocation(account) {
  const { revocation } = account
  if (revocation === undefined) return true
  return !account.tokens && !account.idToken && !account.expired && typeof revocation?.refresh === 'string' && !!revocation.refresh &&
    (revocation.attempt === undefined || (typeof revocation.attempt?.id === 'string' && idPattern.test(revocation.attempt.id) &&
      Number.isFinite(revocation.attempt.expiresAt)))
}

function sameConnection(left, right) {
  return left?.connectionId === right?.connectionId && left?.clientId === right?.clientId && left?.subject === right?.subject
}

export class Accounts {
  constructor({ credentials, key, installationKey, protection = windowsProtection, fetcher = fetch, login = authorizeInBrowser, announce = () => {}, onDisconnect }) {
    this.credentials = credentials
    this.key = key
    this.installationKey = installationKey
    this.protection = protection
    this.fetcher = fetcher
    this.login = login
    this.announce = announce
    this.onDisconnect = onDisconnect
    this.decoded = new Map()
    this.revision = 0
    this.recordVersion = 0
  }

  async installationId() {
    const record = await this.credentials.modifyRecord(this.installationKey, async current => current ?? {
      kind: 'grant', payload: `urn:uuid:${randomUUID()}`,
    })
    if (record.kind !== 'grant' || typeof record.payload !== 'string' || !/^urn:uuid:[a-f0-9-]{36}$/i.test(record.payload)) {
      throw new SiwcError('INVALID_INSTALLATION', 'The saved ChatGPT installation identity is invalid.')
    }
    return record.payload
  }

  async seal(account) {
    const raw = Buffer.from(JSON.stringify(account), 'utf8')
    try {
      return (await this.protection.seal(raw)).toString('base64')
    } finally {
      raw.fill(0)
    }
  }

  async open(id, sealed) {
    if (typeof sealed !== 'string' || !sealed) throw invalidRecord()
    const decoded = this.decoded
    const saved = decoded.get(id)
    if (saved?.sealed === sealed) return saved.account
    const removing = id === this.removing
    const raw = await this.protection.open(Buffer.from(sealed, 'base64'))
    let account
    try {
      account = JSON.parse(raw.toString('utf8'))
    } catch {
      throw invalidRecord()
    } finally {
      raw.fill(0)
    }
    if (typeof account?.clientId !== 'string' || !account.clientId || typeof account.subject !== 'string' ||
        !account.subject || typeof account.connectionId !== 'string' || !idPattern.test(account.connectionId) ||
        (account.removing !== undefined && account.removing !== true) ||
        (account.idToken !== undefined && (typeof account.idToken !== 'string' || !account.idToken)) ||
        !validPendingRevocation(account)) throw invalidRecord()
    if (account.tokens !== undefined && (!Array.isArray(account.tokens?.scopes) ||
        !account.tokens.scopes.includes(planScope) || !account.tokens.scopes.includes('resource.invoke') ||
        !Number.isFinite(account.tokens.expiresAt) || typeof account.tokens.access !== 'string' || !account.tokens.access ||
        typeof account.tokens.refresh !== 'string' || !account.tokens.refresh)) throw invalidRecord()
    if (!removing && !account.removing && !account.revocation &&
        (!this.observedRecords || this.observedRecords[id] === sealed)) decoded.set(id, { sealed, account })
    return account
  }

  async vault(record) {
    if (!record) return { active: null, records: {} }
    if (record.kind !== 'grant') throw invalidRecord()
    const { format, active, records } = record.payload ?? {}
    if (format !== vaultFormat || !records || typeof records !== 'object' || Array.isArray(records) ||
        (active !== null && (typeof active !== 'string' || !Object.hasOwn(records, active))) ||
        Object.entries(records).some(([id, value]) => !idPattern.test(id) || typeof value !== 'string' || !value)) throw invalidRecord()
    return { active, records: { ...records } }
  }

  async activeAccount(vault) {
    if (vault.active === null) return undefined
    return this.open(vault.active, vault.records[vault.active])
  }

  async read() {
    return this.activeAccount(await this.vault(await this.credentials.readRecord(this.key)))
  }

  async catalogAccount() {
    const revision = this.revision
    const vault = await this.vault(await this.credentials.readRecord(this.key))
    const account = await this.activeAccount(vault)
    if (this.changing || revision !== this.revision || vault.active === this.removing ||
        account?.removing || account?.expired || !account?.tokens) return
    return { ...account, registrationId: vault.active, revision }
  }

  async view() {
    const vault = await this.vault(await this.credentials.readRecord(this.key))
    const registrations = []
    for (const [id, sealed] of Object.entries(vault.records)) {
      const account = await this.open(id, sealed)
      registrations.push({
        id, connectionId: account.connectionId, email: typeof account.email === 'string' ? account.email : undefined,
        state: account.removing ? 'removing' : account.revocation ? 'disconnect-pending' : account.tokens ? 'connected'
          : account.expired ? 'expired' : account.idToken ? 'identity-only' : 'disconnected',
      })
    }
    return { active: vault.active, registrations }
  }

  async update(update) {
    return this.credentials.modifyRecord(this.key, async current => {
      const vault = await this.vault(current)
      if (await update(vault) === false) return undefined
      return { kind: 'grant', payload: { format: vaultFormat, ...vault } }
    })
  }

  stopRequests(reason) {
    const running = this.requestConnection
    this.requestConnection = undefined
    running?.controller.abort(reason)
  }

  invalidateConnection(reason) {
    this.revision++
    this.stopRequests(reason)
  }

  async changeSelection(change) {
    if (this.changing) throw accountChanged()
    this.changing = true
    try {
      await change()
    } finally {
      this.changing = false
    }
    this.announce()
  }

  ensureRevision(revision) {
    if (this.changing || revision !== this.revision) throw accountChanged()
  }

  async requestAccount(expected, vault) {
    if (vault.active !== expected.registrationId) return
    const account = await this.activeAccount(vault)
    if (account && !account.removing && !account.revocation && sameConnection(account, expected)) return account
  }

  async credentialsChanged() {
    const version = ++this.recordVersion
    const running = this.requestConnection
    const vault = await this.credentials.readRecord(this.key).then(record => this.vault(record)).catch(() => undefined)
    if (version !== this.recordVersion) return
    this.observedRecords = vault?.records ?? {}
    for (const [id, { sealed }] of this.decoded) {
      if (this.observedRecords[id] !== sealed) this.decoded.delete(id)
    }
    if (!running || running !== this.requestConnection) return
    const current = vault && await this.requestAccount(running, vault).catch(() => undefined)
    if (version !== this.recordVersion || running !== this.requestConnection) return
    if (current?.tokens && !current.expired) return
    this.invalidateConnection(current?.expired ? reauthorizationRequired() : undefined)
    return true
  }

  async requestSignal(account) {
    this.ensureRevision(account.revision)
    let current, version
    do {
      version = this.recordVersion
      // rc.5 readRecord serves a watcher-backed snapshot. An unchanged transaction
      // reconciles from disk before a new request gets a connection signal.
      const vault = await this.vault(await this.credentials.modifyRecord(this.key, async () => undefined))
      current = await this.requestAccount(account, vault)
    } while (version !== this.recordVersion)
    if (current?.expired) throw reauthorizationRequired()
    this.ensureRevision(account.revision)
    if (!current?.tokens || this.removing === account.registrationId) throw accountChanged()
    const { registrationId, connectionId, clientId, subject } = account
    if (this.requestConnection?.registrationId !== registrationId || !sameConnection(this.requestConnection, account)) {
      this.stopRequests()
      this.requestConnection = { registrationId, connectionId, clientId, subject, controller: new AbortController() }
    }
    return this.requestConnection.controller.signal
  }

  async isCurrentRegistration(id, connectionId, activeOnly = false) {
    if (this.removing === id) return false
    const vault = await this.vault(await this.credentials.readRecord(this.key))
    if ((activeOnly && vault.active !== id) || !Object.hasOwn(vault.records, id)) return false
    const account = await this.open(id, vault.records[id])
    return this.removing !== id && !account.removing && !account.revocation && account.connectionId === connectionId
  }

  async isCurrentActiveConnection(registrationId, connectionId) {
    if (typeof registrationId !== 'string' || !registrationId || typeof connectionId !== 'string' || !connectionId) return false
    if (this.removing === registrationId) return false
    // Called inside CatalogStore's reconciled credential transaction via a
    // non-nested readRecord, and also safe as a standalone read check.
    const vault = await this.vault(await this.credentials.readRecord(this.key))
    if (vault.active !== registrationId) return false
    const account = await this.activeAccount(vault)
    return this.removing !== registrationId && Boolean(account) && !account.removing && !account.revocation &&
      Boolean(account.tokens) && !account.expired && account.connectionId === connectionId
  }

  async select(id) {
    if (this.removing) throw accountChanged()
    await this.changeSelection(() => this.update(async vault => {
      if (!Object.hasOwn(vault.records, id)) throw new SiwcError('ACCOUNT_NOT_FOUND', 'This ChatGPT registration is unavailable.')
      if (vault.active === id) return false
      const account = await this.open(id, vault.records[id])
      if (account.removing || account.revocation) throw accountChanged()
      const sealed = await this.seal({ ...account, connectionId: randomUUID() })
      this.invalidateConnection()
      vault.records[id] = sealed
      vault.active = id
    }))
  }

  async accountForTarget(vault, target) {
    if (vault.active !== (target?.id ?? null)) throw accountChanged()
    const account = await this.activeAccount(vault)
    if (account?.connectionId !== target?.connectionId || account?.removing || account?.revocation) throw accountChanged()
    return account
  }

  async signIn(session, { target = null, requestConsent = false, addAccount = false } = {}) {
    if (this.removing || this.signingIn) throw accountChanged()
    this.signingIn = true
    try {
      await this.connect(session, { target, requestConsent, addAccount })
    } finally {
      this.signingIn = false
    }
  }

  async connect(session, { target, requestConsent, addAccount }) {
    let previous
    if (!addAccount) await this.update(async vault => {
      session.signal.throwIfAborted()
      previous = await this.accountForTarget(vault, target)
      return false
    })
    const account = await this.login({
      hostId: await this.installationId(), clientId: previous?.clientId, idTokenHint: previous?.idToken,
      requestConsent, signal: session.signal, fetcher: this.fetcher,
      displayUrl: url => session.notify({ message: 'Continue with ChatGPT in your system browser.', url }),
    })
    if (previous && (account.clientId !== previous.clientId || account.subject !== previous.subject)) {
      throw new SiwcError('ACCOUNT_MISMATCH', 'The ChatGPT account does not match the selected registration.')
    }
    const slot = previous ? target.id : randomUUID()
    const sealed = await this.seal({ ...account, connectionId: randomUUID() })
    session.signal.throwIfAborted()
    await this.changeSelection(() => this.update(async live => {
      session.signal.throwIfAborted()
      if (!addAccount && !sameConnection(previous, await this.accountForTarget(live, target))) throw accountChanged()
      let selected = slot
      for (const [id, stored] of Object.entries(live.records)) {
        session.signal.throwIfAborted()
        if (id === slot) continue
        const other = await this.open(id, stored)
        if (other.clientId === account.clientId) {
          if (other.removing || other.revocation) throw accountChanged()
          if (other.subject !== account.subject) throw new SiwcError('ACCOUNT_MISMATCH', 'The ChatGPT identity does not match its saved registration.')
          selected = id
          break
        }
      }
      session.signal.throwIfAborted()
      this.invalidateConnection()
      live.records[selected] = sealed
      live.active = selected
    }))
    if (!account.tokens) session.notify({ message: 'ChatGPT sign-in succeeded. Plan usage still needs consent.' })
  }

  async signOut(session, target) {
    if (this.removing || this.signingIn || !target) throw accountChanged()
    const { id, connectionId } = target
    let attempt
    let disconnected = false
    await this.changeSelection(async () => {
      await this.update(async vault => {
        session.signal.throwIfAborted()
        if (!Object.hasOwn(vault.records, id)) throw accountChanged()
        const current = await this.open(id, vault.records[id])
        if (current.connectionId !== connectionId || current.removing || (!current.revocation && vault.active !== id)) throw accountChanged()
        assertRevocationAvailable(current)
        const { idToken, tokens, expired, revocation, ...registration } = current
        if (!idToken && !tokens && !expired && !revocation) throw new SiwcError('SIGN_IN_REQUIRED', 'There is no ChatGPT plan connection to disconnect.')
        if (!revocation) registration.connectionId = randomUUID()
        const refresh = revocation?.refresh ?? tokens?.refresh
        if (refresh) {
          const lease = { id: randomUUID(), expiresAt: Date.now() + revocationLeaseMs }
          registration.revocation = { refresh, attempt: lease }
          attempt = { lease, clientId: registration.clientId, connectionId: registration.connectionId, refresh }
        }
        vault.records[id] = await this.seal(registration)
        session.signal.throwIfAborted()
        disconnected = !revocation
      })
      if (disconnected) {
        this.decoded = new Map(this.decoded)
        this.decoded.delete(id)
        this.invalidateConnection()
        try { await this.onDisconnect?.(id) } catch { /* Catalog cleanup must not fail sign-out. */ }
      }
    })
    session.notify({ code: 'DISCONNECTING' })

    let remoteRevoked = true
    if (attempt) {
      const { lease, clientId, connectionId: detachedId, refresh } = attempt
      try {
        const duration = Math.min(revocationTimeoutMs, lease.expiresAt - Date.now() - 1_000)
        if (duration <= 0) throw accountChanged()
        const signal = AbortSignal.any([session.signal, AbortSignal.timeout(duration)])
        signal.throwIfAborted()
        await revokeAuthorization({ clientId, tokens: { refresh } }, { fetcher: this.fetcher, signal })
      } catch { remoteRevoked = false }

      try {
        await this.update(async vault => {
          if (!Object.hasOwn(vault.records, id)) return false
          const { revocation, ...current } = await this.open(id, vault.records[id])
          if (current.removing || current.connectionId !== detachedId || revocation?.attempt?.id !== lease.id) return false
          if (!remoteRevoked) current.revocation = { refresh }
          vault.records[id] = await this.seal(current)
        })
      } catch { remoteRevoked = false }
    }
    session.notify({
      code: remoteRevoked ? 'DISCONNECTED' : 'REVOCATION_UNCONFIRMED',
      message: remoteRevoked ? 'Disconnected from ChatGPT.' : 'Disconnected locally. Retry revocation or check ChatGPT settings.',
    })
  }

  async remove(id, connectionId, clearSettings, signal) {
    if (this.removing || this.changing || this.signingIn) throw accountChanged()
    this.removing = id
    // An in-flight decrypt may still finish with a copy of the previous vault.
    this.decoded = new Map(this.decoded)
    this.decoded.delete(id)
    try {
      function assertPresent(vault) {
        if (!Object.hasOwn(vault.records, id)) throw new SiwcError('ACCOUNT_NOT_FOUND', 'This ChatGPT registration is unavailable.')
      }
      const before = await this.vault(await this.credentials.readRecord(this.key))
      assertPresent(before)
      if ((await this.open(id, before.records[id])).connectionId !== connectionId) throw accountChanged()
      let account
      const markForRemoval = () => this.update(async vault => {
        assertPresent(vault)
        account = await this.open(id, vault.records[id])
        if (account.connectionId !== connectionId || (vault.active === id && !this.changing)) throw accountChanged()
        assertRevocationAvailable(account)
        if (account.removing) return false
        if (vault.active === id) {
          this.invalidateConnection()
          vault.active = null
        }
        vault.records[id] = await this.seal({ ...account, removing: true })
      })
      if (before.active === id) await this.changeSelection(markForRemoval)
      else await markForRemoval()

      // Settings and vault writes share the credential lock. Keep the pending
      // row available for retry until cleanup succeeds in a separate write.
      await clearSettings(id)
      let remoteRevoked = true
      const revoking = account.revocation ? { clientId: account.clientId, tokens: { refresh: account.revocation.refresh } } : account
      try { await revokeAuthorization(revoking, { fetcher: this.fetcher, signal }) }
      catch { remoteRevoked = false }

      await this.update(async vault => {
        if (!Object.hasOwn(vault.records, id)) return false
        const current = await this.open(id, vault.records[id])
        if (!current.removing || current.connectionId !== connectionId) throw accountChanged()
        delete vault.records[id]
      })
      return remoteRevoked
    } finally {
      this.removing = undefined
    }
  }

  async accessRegistration(registrationId, connectionId, signal) {
    return this.access(undefined, signal, undefined, { registrationId, connectionId })
  }

  async access(expected, signal, rejectedAccess, selection) {
    signal?.throwIfAborted()
    const revision = this.revision
    const vault = await this.vault(await this.credentials.readRecord(this.key))
    if (selection && vault.active !== selection.registrationId) throw accountChanged()
    const account = await this.activeAccount(vault)
    if (vault.active === this.removing || account?.removing) throw accountChanged()
    if ((selection && account?.connectionId !== selection.connectionId) ||
        (expected && (!sameConnection(account, expected) || (expected.registrationId !== undefined && expected.registrationId !== vault.active)))) {
      throw accountChanged()
    }
    if (account?.expired) throw reauthorizationRequired()
    this.ensureRevision(revision)
    if (!account?.tokens) throw new SiwcError('SIGN_IN_REQUIRED', 'Connect ChatGPT and allow plan usage before choosing this model.')
    const resolved = value => ({ ...value, revision, registrationId: vault.active })
    if (account.tokens.expiresAt > Date.now() + minimumLifetimeMs && account.tokens.access !== rejectedAccess) return resolved(account)

    // The credential transaction holds the cross-process lock while rotating the token.
    // Persist a replacement even if the initiating chat cancels after refresh begins.
    const record = await this.update(async liveVault => {
      signal?.throwIfAborted()
      const live = await this.activeAccount(liveVault)
      if (liveVault.active !== vault.active || !sameConnection(live, account)) throw accountChanged()
      if (!live?.tokens || live.expired) throw reauthorizationRequired()
      this.ensureRevision(revision)
      if (live.tokens.expiresAt > Date.now() + minimumLifetimeMs && live.tokens.access !== rejectedAccess) return false
      let tokens
      try {
        tokens = await refreshAuthorization(live, { fetcher: this.fetcher })
      } catch (error) {
        if (!isTerminalRefreshError(error)) throw error
      }
      liveVault.records[liveVault.active] = await this.seal({ ...live, tokens, expired: tokens === undefined })
    })
    signal?.throwIfAborted()
    const refreshedVault = await this.vault(record)
    const refreshed = await this.activeAccount(refreshedVault)
    if (refreshedVault.active !== vault.active || !sameConnection(refreshed, account)) throw accountChanged()
    if (!refreshed?.tokens) throw reauthorizationRequired()
    this.ensureRevision(revision)
    return resolved(refreshed)
  }
}
