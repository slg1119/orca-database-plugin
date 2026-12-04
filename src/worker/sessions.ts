import { readFile } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import type { ConnectionConfig, LocalOverrides } from '../shared/model.ts'
import { appError } from '../shared/protocol.ts'
import type { CredentialStore } from './credentials.ts'
import { createCredentials } from './credentials.ts'
import type { Driver, ResolvedTarget, Session } from './drivers/driver.ts'
import { loadDriver } from './drivers/index.ts'
import type { Tunnel, TunnelSpec } from './tunnel.ts'
import { openTunnel } from './tunnel.ts'
import { mapDriverError } from './util/errors.ts'
import { resolveSqliteFile } from './drivers/sqlite/path.ts'

export type SessionClock = {
  now(): number
  setTimeout(callback: () => void, delayMs: number): unknown
  clearTimeout(handle: unknown): void
}

const realClock: SessionClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
}

export type ManagedSession = { session: Session; driver: Driver }
export type ConsoleSession = ManagedSession & { reopened: boolean }
type SessionOpener = (spec: TunnelSpec) => Promise<Tunnel>

type TunnelEntry = { promise: Promise<Tunnel>; refs: number; closing?: Promise<void> }
type MetaSlot = { session?: Session; driver?: Driver; busy: boolean; timer?: unknown }
type MetaPool = { slots: MetaSlot[]; waiters: (() => void)[] }
type ConsoleRecord = { connId: string; session: Session; driver: Driver; busy: boolean; timer?: unknown }

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map(key => `${JSON.stringify(key)}:${stable((value as Record<string, unknown>)[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

function isTagged(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && (error as { code?: unknown }).code === 'action_failed')
}

export class SessionManager {
  private readonly orca: OrcaWorkerApi
  private readonly credentials: CredentialStore
  private readonly clock: SessionClock
  private readonly tunnelOpener: SessionOpener
  private readonly hashes = new Map<string, string>()
  private readonly tunnels = new Map<string, TunnelEntry>()
  private readonly metaPools = new Map<string, MetaPool>()
  private readonly consoles = new Map<string, ConsoleRecord>()
  private readonly reopenedConsoles = new Set<string>()

  constructor(orca: OrcaWorkerApi, options?: {
    credentials?: CredentialStore
    clock?: SessionClock
    openTunnel?: SessionOpener
  }) {
    this.orca = orca
    this.credentials = options?.credentials ?? createCredentials(orca)
    this.clock = options?.clock ?? realClock
    this.tunnelOpener = options?.openTunnel ?? openTunnel
  }

  private state(connId: string, state: 'connecting' | 'connected' | 'idle' | 'error', message?: string): void {
    this.orca.panels.post('conn.state', { connId, state, ...(message ? { message } : {}) })
  }

  private async changedConfig(connId: string, hash: string): Promise<void> {
    const previous = this.hashes.get(connId)
    if (previous === undefined) {
      this.hashes.set(connId, hash)
      return
    }
    if (previous === hash) return
    await this.closeConnection(connId, false)
    this.hashes.set(connId, hash)
  }

  private async checkConfig(conn: ConnectionConfig): Promise<void> {
    const local = await this.credentials.getLocal(conn.id)
    await this.changedConfig(conn.id, stable({ shared: conn, local }))
  }

  private async makeTarget(conn: ConnectionConfig, purpose: ResolvedTarget['purpose'], holdTunnel: boolean): Promise<{
    target: ResolvedTarget
    releaseTunnel: () => Promise<void>
    hasPassword: boolean
    hasUser: boolean
  }> {
    const uriOnlyMongo = conn?.driver === 'mongodb' && Boolean(conn.mongodb?.connectionString?.trim())
    if (!conn || typeof conn.id !== 'string' || !conn.id
      || (conn.driver !== 'sqlite' && (typeof conn.host !== 'string' || !Number.isInteger(conn.port) || (!conn.host && !uriOnlyMongo)))) {
      throw appError('invalid', 'Connection settings are incomplete')
    }
    if (conn.driver === 'sqlite') {
      if (typeof conn.file !== 'string' || !conn.file.trim()) throw appError('invalid', 'SQLite database file is required')
      let workspaceRoot: string | undefined
      if (conn.file !== ':memory:' && !isAbsolute(conn.file)) {
        const context = this.orca.host.has('workspace.readContext')
          ? await this.orca.host.call('workspace.readContext', {})
          : null
        const workspaceId = context?.workspaceId
        if (!workspaceId || !this.orca.host.has('workspace.list')) {
          throw appError('invalid', 'A relative SQLite path needs an open Orca workspace')
        }
        const { workspaces } = await this.orca.host.call('workspace.list', {})
        workspaceRoot = workspaces.find(workspace => workspace.id === workspaceId)?.path
        if (!workspaceRoot) throw appError('invalid', 'Could not find the current Orca workspace root for the SQLite file')
      }
      return {
        target: {
          // SQLite is local and does not use network address fields.
          host: '', port: 0, originalHost: '',
          filePath: conn.file === ':memory:'
            ? `file:orca-db-explorer-${encodeURIComponent(conn.id)}?mode=memory&cache=shared`
            : resolveSqliteFile(conn.file, workspaceRoot ?? process.cwd()),
          tls: { mode: 'disable' },
          readOnly: Boolean(conn.readOnly),
          connectTimeoutMs: 10_000,
          ...(purpose === 'meta' ? { statementTimeoutMs: 30_000 } : {}),
          purpose
        },
        releaseTunnel: async () => {},
        hasPassword: false,
        hasUser: true
      }
    }
    if (typeof conn.host !== 'string' || (!conn.host && !uriOnlyMongo) || typeof conn.port !== 'number' || !Number.isInteger(conn.port)) {
      throw appError('invalid', 'Connection settings are incomplete')
    }
    const configuredHost = conn.host
    const configuredPort = conn.port
    const local = await this.credentials.getLocal(conn.id)
    await this.changedConfig(conn.id, stable({ shared: conn, local }))
    const [password, sshPassword, sshPassphrase] = await Promise.all([
      this.credentials.getSecret(conn.id, 'password'),
      this.credentials.getSecret(conn.id, 'ssh-password'),
      this.credentials.getSecret(conn.id, 'ssh-passphrase')
    ])
    let ca: string | undefined
    const caFile = local.tls?.caFile
    if (caFile) {
      try {
        ca = await readFile(caFile, 'utf8')
      } catch (error) {
        throw appError('tls', `Could not read CA file ${caFile}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }

    let host = configuredHost
    let port = configuredPort
    let releaseTunnel = async () => {}
    if (conn.ssh) {
      const auth = local.ssh?.auth ?? 'agent'
      const entry = await this.ensureTunnel(conn, local, auth, sshPassword ?? undefined, sshPassphrase ?? undefined)
      host = '127.0.0.1'
      port = (await entry.promise).localPort
      if (holdTunnel) {
        entry.refs++
        let released = false
        releaseTunnel = async () => {
          if (released) return
          released = true
          await this.releaseTunnel(conn.id, entry)
        }
      }
    }
    return {
      target: {
        host,
        port,
        originalHost: configuredHost,
        ...(conn.database !== undefined ? { database: conn.database } : {}),
        ...(conn.connectString !== undefined ? { connectString: conn.connectString } : {}),
        ...(conn.oracle?.sid !== undefined ? { oracleSid: conn.oracle.sid } : {}),
        ...(local.user !== undefined ? { user: local.user } : {}),
        ...(password !== null ? { password } : {}),
        tls: { mode: conn.tls?.mode ?? 'disable', ...(ca !== undefined ? { ca } : {}), ...(caFile ? { caFile } : {}), ...(local.tls?.walletDir ? { walletDir: local.tls.walletDir } : {}) },
        readOnly: Boolean(conn.readOnly),
        connectTimeoutMs: 10_000,
        ...(purpose === 'meta' ? { statementTimeoutMs: 30_000 } : {}),
        purpose
      },
      releaseTunnel,
      hasPassword: password !== null,
      hasUser: Boolean(local.user?.trim())
    }
  }

  private async ensureTunnel(conn: ConnectionConfig, local: LocalOverrides, auth: NonNullable<LocalOverrides['ssh']>['auth'], password?: string, passphrase?: string): Promise<TunnelEntry> {
    const current = this.tunnels.get(conn.id)
    if (current) return current
    const entry: TunnelEntry = { refs: 0, promise: Promise.resolve({ localPort: 0, close: async () => {} }) }
    const spec: TunnelSpec = {
      sshHost: conn.ssh!.host,
      sshPort: conn.ssh!.port,
      user: local.ssh?.user ?? '',
      auth: auth ?? 'agent',
      ...(local.ssh?.keyFile ? { keyFile: local.ssh.keyFile } : {}),
      ...(password !== undefined ? { password } : {}),
      ...(passphrase !== undefined ? { passphrase } : {}),
      dstHost: conn.host!,
      dstPort: conn.port!,
      onHostKey: async fingerprint => {
        const key = `ssh-known:${conn.ssh!.host}:${conn.ssh!.port}`
        const known = await this.orca.storage.get(key)
        if (typeof known === 'string' && known !== fingerprint) {
          throw appError('ssh', `host key changed for ${conn.ssh!.host}:${conn.ssh!.port}`)
        }
        if (known === null) await this.orca.storage.set(key, fingerprint)
      }
    }
    entry.promise = this.tunnelOpener(spec).then(tunnel => {
      return tunnel
    }).catch(error => {
      this.tunnels.delete(conn.id)
      throw error
    })
    this.tunnels.set(conn.id, entry)
    try {
      await entry.promise
      return entry
    } catch (error) {
      throw error
    }
  }

  private async releaseTunnel(connId: string, entry: TunnelEntry): Promise<void> {
    entry.refs = Math.max(0, entry.refs - 1)
    if (entry.refs || this.tunnels.get(connId) !== entry) return
    this.tunnels.delete(connId)
    if (entry.closing) return entry.closing
    entry.closing = entry.promise.then(tunnel => tunnel.close()).catch(() => {})
    await entry.closing
  }

  private async openSession(conn: ConnectionConfig, purpose: ResolvedTarget['purpose']): Promise<ManagedSession> {
    if (conn.driver === 'redis' || conn.driver === 'mongodb') throw appError('invalid', 'Use the NoSQL request path for this connection')
    this.state(conn.id, 'connecting')
    let releaseTunnel: () => Promise<void> = async () => {}
    let hasPassword = false
    let hasUser = true
    let driver: Driver | undefined
    try {
      const resolved = await this.makeTarget(conn, purpose, true)
      releaseTunnel = resolved.releaseTunnel
      hasPassword = resolved.hasPassword
      hasUser = resolved.hasUser
      driver = await loadDriver(conn.driver)
      const raw = await driver.open(resolved.target)
      let released = false
      const session: Session = {
        get serverVersion() { return raw.serverVersion },
        get closed() { return raw.closed },
        execute: (sql, options) => raw.execute(sql, options),
        cancel: () => raw.cancel(),
        close: async () => {
          if (released) return
          released = true
          try { if (!raw.closed) await raw.close() } finally { await releaseTunnel() }
        }
      }
      this.state(conn.id, 'connected')
      return { session, driver }
    } catch (error) {
      await releaseTunnel()
      this.state(conn.id, 'error', error instanceof Error ? error.message : String(error))
      if (isTagged(error)) throw error
      if (driver) throw mapDriverError(driver, error, { hasPassword, hasUser })
      throw error
    }
  }

  async resolveTarget(conn: ConnectionConfig, purpose: ResolvedTarget['purpose']): Promise<ResolvedTarget> {
    const resolved = await this.makeTarget(conn, purpose, false)
    return resolved.target
  }

  /** Resolves local credentials and holds the existing tunnel while a NoSQL request is active. */
  async withTarget<T>(
    conn: ConnectionConfig,
    purpose: ResolvedTarget['purpose'],
    run: (target: ResolvedTarget, credentials: { hasPassword: boolean; hasUser: boolean }) => Promise<T>
  ): Promise<T> {
    this.state(conn.id, 'connecting')
    let resolved: Awaited<ReturnType<SessionManager['makeTarget']>> | undefined
    try {
      resolved = await this.makeTarget(conn, purpose, true)
      const result = await run(resolved.target, { hasPassword: resolved.hasPassword, hasUser: resolved.hasUser })
      this.state(conn.id, 'idle')
      return result
    } catch (error) {
      this.state(conn.id, 'error', error instanceof Error ? error.message : String(error))
      throw error
    } finally {
      if (resolved) await resolved.releaseTunnel()
    }
  }

  private async closeSlot(connId: string, pool: MetaPool, slot: MetaSlot): Promise<void> {
    if (slot.timer !== undefined) this.clock.clearTimeout(slot.timer)
    const index = pool.slots.indexOf(slot)
    if (index >= 0) pool.slots.splice(index, 1)
    try { if (slot.session) await slot.session.close() } finally { this.wakeMeta(connId, pool) }
  }

  private wakeMeta(_connId: string, pool: MetaPool): void {
    pool.waiters.shift()?.()
  }

  private async acquireMeta(conn: ConnectionConfig): Promise<{ pool: MetaPool; slot: MetaSlot }> {
    await this.checkConfig(conn)
    let pool = this.metaPools.get(conn.id)
    if (!pool) {
      pool = { slots: [], waiters: [] }
      this.metaPools.set(conn.id, pool)
    }
    const currentPool = pool
    while (true) {
      for (const slot of [...currentPool.slots]) {
        if (slot.session?.closed) await this.closeSlot(conn.id, currentPool, slot)
      }
      const free = currentPool.slots.find(slot => !slot.busy && slot.session)
      if (free) {
        if (free.timer !== undefined) this.clock.clearTimeout(free.timer)
        free.timer = undefined
        free.busy = true
        return { pool: currentPool, slot: free }
      }
      if (currentPool.slots.length < 2) {
        const slot: MetaSlot = { busy: true }
        currentPool.slots.push(slot)
        try {
          const opened = await this.openSession(conn, 'meta')
          slot.session = opened.session
          slot.driver = opened.driver
          return { pool: currentPool, slot }
        } catch (error) {
          const index = currentPool.slots.indexOf(slot)
          if (index >= 0) currentPool.slots.splice(index, 1)
          this.wakeMeta(conn.id, currentPool)
          throw error
        }
      }
      await new Promise<void>(resolve => currentPool.waiters.push(resolve))
    }
  }

  async withMeta<T>(conn: ConnectionConfig, fn: (session: Session, driver: Driver) => Promise<T>): Promise<T> {
    const { pool, slot } = await this.acquireMeta(conn)
    try {
      return await fn(slot.session!, slot.driver!)
    } catch (error) {
      if (isTagged(error)) throw error
      throw mapDriverError(slot.driver!, error, { hasPassword: true })
    } finally {
      if (!slot.session?.closed && this.metaPools.get(conn.id) === pool && pool.slots.includes(slot)) {
        slot.busy = false
        const waiter = pool.waiters.shift()
        if (waiter) waiter()
        else {
          slot.timer = this.clock.setTimeout(() => {
            void this.closeSlot(conn.id, pool, slot).then(() => {
              if (!pool.slots.length) this.state(conn.id, 'idle')
            }).catch(error => {
              this.state(conn.id, 'error', error instanceof Error ? error.message : String(error))
            })
          }, 10 * 60 * 1000)
          this.state(conn.id, 'idle')
        }
      } else {
        await this.closeSlot(conn.id, pool, slot)
      }
    }
  }

  async console(conn: ConnectionConfig, consoleId: string): Promise<ConsoleSession> {
    if (!consoleId) throw appError('invalid', 'Console id is required')
    await this.changedConfig(conn.id, stable({ shared: conn, local: await this.credentials.getLocal(conn.id) }))
    const previous = this.consoles.get(consoleId)
    const wasOpen = previous !== undefined
    if (previous?.connId === conn.id && !previous.session.closed) {
      if (previous.timer !== undefined) this.clock.clearTimeout(previous.timer)
      previous.timer = undefined
      previous.busy = true
      return { session: previous.session, driver: previous.driver, reopened: false }
    }
    if (previous) await this.closeConsole(consoleId)
    const reopened = this.reopenedConsoles.delete(consoleId) || wasOpen
    const opened = await this.openSession(conn, 'console')
    const record: ConsoleRecord = { connId: conn.id, ...opened, busy: true }
    this.consoles.set(consoleId, record)
    return { ...opened, reopened }
  }

  markConsoleIdle(consoleId: string): void {
    const record = this.consoles.get(consoleId)
    if (!record || record.session.closed) return
    record.busy = false
    if (record.timer !== undefined) this.clock.clearTimeout(record.timer)
    record.timer = this.clock.setTimeout(() => {
      if (record.busy || this.consoles.get(consoleId) !== record) return
      this.consoles.delete(consoleId)
      this.reopenedConsoles.add(consoleId)
      void record.session.close().catch(() => {}).then(() => this.state(record.connId, 'idle'))
    }, 30 * 60 * 1000)
  }

  markConsoleBusy(consoleId: string): void {
    const record = this.consoles.get(consoleId)
    if (!record) return
    if (record.timer !== undefined) this.clock.clearTimeout(record.timer)
    record.timer = undefined
    record.busy = true
  }

  async closeConsole(consoleId: string): Promise<void> {
    const record = this.consoles.get(consoleId)
    this.consoles.delete(consoleId)
    this.reopenedConsoles.delete(consoleId)
    if (!record) return
    if (record.timer !== undefined) this.clock.clearTimeout(record.timer)
    try { await record.session.close() } finally { this.state(record.connId, 'idle') }
  }

  async openTransient(conn: ConnectionConfig, purpose: 'test' = 'test'): Promise<ManagedSession> {
    return this.openSession(conn, purpose)
  }

  private async closeConnection(connId: string, removeHash = true): Promise<void> {
    const pool = this.metaPools.get(connId)
    if (pool) {
      this.metaPools.delete(connId)
      for (const waiter of pool.waiters.splice(0)) waiter()
      await Promise.allSettled(pool.slots.map(async slot => {
        if (slot.timer !== undefined) this.clock.clearTimeout(slot.timer)
        if (slot.session) await slot.session.close()
      }))
    }
    const consoles = [...this.consoles.entries()].filter(([, record]) => record.connId === connId)
    for (const [id] of consoles) {
      try { await this.closeConsole(id) } catch { /* continue closing the remaining sessions */ }
    }
    const tunnel = this.tunnels.get(connId)
    if (tunnel) {
      this.tunnels.delete(connId)
      if (tunnel.closing) await tunnel.closing
      else {
        tunnel.closing = tunnel.promise.then(value => value.close()).catch(() => {})
        await tunnel.closing
      }
    }
    if (removeHash) this.hashes.delete(connId)
    this.state(connId, 'idle')
  }

  async disconnect(connId: string): Promise<void> {
    await this.closeConnection(connId)
  }

  async closeAll(): Promise<void> {
    const ids = new Set([...this.hashes.keys(), ...this.metaPools.keys(), ...[...this.consoles.values()].map(record => record.connId), ...this.tunnels.keys()])
    await Promise.all([...ids].map(id => this.closeConnection(id)))
  }
}
