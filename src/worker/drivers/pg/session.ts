import { Client, DatabaseError, Query } from 'pg'
import type { ClientConfig, Connection, QueryArrayResult, QueryResultBase } from 'pg'
import { isIP } from 'node:net'
import { checkServerIdentity } from 'node:tls'
import type { ConnectionOptions } from 'node:tls'
import type { RawValue } from '../../../shared/model.ts'
import type { ExecOptions, ExecOutcome, ResolvedTarget, Session } from '../driver.ts'
import { connectionError } from './errors.ts'
import { textParser } from './values.ts'

function sslOptions(target: ResolvedTarget): false | ConnectionOptions {
  switch (target.tls.mode) {
    case 'disable': return false
    case 'require': return { rejectUnauthorized: false }
    case 'verify-ca': return {
      ca: target.tls.ca,
      rejectUnauthorized: true,
      checkServerIdentity: () => undefined
    }
    case 'verify-full': return {
      ca: target.tls.ca,
      rejectUnauthorized: true,
      servername: isIP(target.originalHost) ? undefined : target.originalHost,
      checkServerIdentity: (_host, cert) => checkServerIdentity(target.originalHost, cert)
    }
  }
}

export function clientConfig(target: ResolvedTarget): ClientConfig {
  return {
    host: target.host,
    port: target.port,
    database: target.database ?? 'postgres',
    user: target.user,
    password: target.password,
    ...(target.readOnly ? { options: '-c default_transaction_read_only=on' } : {}),
    ssl: sslOptions(target),
    sslnegotiation: 'postgres',
    connectionTimeoutMillis: target.connectTimeoutMs,
    types: { getTypeParser: textParser },
    pipeline: false
  }
}

// pg 8.23's bounded portal hooks are present at runtime, but not in @types/pg.
const queryHooks = Query.prototype as unknown as {
  handleCommandComplete(message: unknown, connection: Connection): void
  handleEmptyQuery(connection: Connection): void
  handleError(error: Error, connection: Connection): void
}

class BoundedQuery extends Query<RawValue[]> {
  private syncSent = false

  handlePortalSuspended(connection: Connection): void {
    connection.close({ type: 'P', name: '' }, false)
    connection.sync()
    this.syncSent = true
  }

  handleCommandComplete(message: unknown, connection: Connection): void {
    this.syncSent = true
    queryHooks.handleCommandComplete.call(this, message, connection)
  }

  handleEmptyQuery(connection: Connection): void {
    this.syncSent = true
    queryHooks.handleEmptyQuery.call(this, connection)
  }

  handleError(error: Error, connection: Connection): void {
    if (error instanceof DatabaseError && !this.syncSent) {
      connection.sync()
      this.syncSent = true
    }
    queryHooks.handleError.call(this, error, connection)
  }
}

function queryRows(client: Client, text: string, values: unknown[] = []): Promise<QueryArrayResult<RawValue[]>> {
  const config = { text, values, rowMode: 'array' as const, queryMode: 'extended' }
  return client.query<RawValue[]>(config)
}

function boundedRows(client: Client, text: string, values: unknown[], maxRows: number): Promise<QueryArrayResult<RawValue[]>> {
  const config = { text, values, rowMode: 'array' as const, queryMode: 'extended', rows: maxRows + 1 }
  return new Promise((resolve, reject) => {
    client.query(new BoundedQuery(config, (error, result) => error ? reject(error) : resolve(result)))
  })
}

async function connect(target: ResolvedTarget): Promise<Client> {
  const client = new Client(clientConfig(target))
  client.on('error', () => {})
  try {
    await client.connect()
    return client
  } catch (error) {
    client.connection.stream.destroy()
    throw connectionError(error, target)
  }
}

type PgClientWithPid = Client & { processID: number }

class PgSession implements Session {
  readonly serverVersion: string
  private readonly client: Client
  private readonly target: ResolvedTarget
  private readonly typeNames = new Map<number, string>()
  private ended = false
  private closePromise?: Promise<void>
  private active?: object
  private cancelling?: Promise<void>

  constructor(client: Client, target: ResolvedTarget, serverVersion: string) {
    this.client = client
    this.target = target
    this.serverVersion = serverVersion
    client.on('error', () => { this.ended = true })
    client.on('end', () => { this.ended = true })
  }

  get closed(): boolean { return this.ended }

  private async resolveTypes(result: QueryResultBase): Promise<void> {
    const missing = [...new Set(result.fields.map(field => field.dataTypeID))]
      .filter(oid => !this.typeNames.has(oid))
    if (!missing.length) return
    const { rows } = await queryRows(this.client,
      'SELECT oid::text, typname FROM pg_catalog.pg_type WHERE oid = ANY($1::oid[])', [missing])
    for (const [oid, name] of rows) this.typeNames.set(Number(oid), String(name))
  }

  async execute(sql: string, options: ExecOptions): Promise<ExecOutcome> {
    if (this.cancelling) await this.cancelling
    if (this.closed) throw new Error('PostgreSQL session is closed')
    if (this.active) throw new Error('PostgreSQL session already has a running statement')
    if (!Number.isSafeInteger(options.maxRows) || options.maxRows < 0 || options.maxRows >= 2 ** 31 - 1) {
      throw new RangeError('Invalid PostgreSQL maxRows')
    }
    this.active = {}
    try {
      const result = await boundedRows(this.client, sql, options.params ?? [], options.maxRows)
      if (result.fields.length || result.rows.length || result.command === 'SELECT' || result.command === 'SHOW') {
        await this.resolveTypes(result)
        return {
          kind: 'rows',
          columns: result.fields.map(field => ({
            name: field.name,
            type: this.typeNames.get(field.dataTypeID) ?? String(field.dataTypeID)
          })),
          rows: result.rows.slice(0, options.maxRows),
          truncated: result.rows.length > options.maxRows
        }
      }
      if (['INSERT', 'UPDATE', 'DELETE', 'MERGE'].includes(result.command)) {
        return { kind: 'update', affected: result.rowCount ?? 0 }
      }
      return { kind: 'ok' }
    } catch (error) {
      throw connectionError(error, this.target)
    } finally {
      this.active = undefined
    }
  }

  cancel(): Promise<void> {
    if (this.cancelling) return this.cancelling
    if (!this.active || this.closed) return Promise.resolve()
    const active = this.active
    this.cancelling = this.cancelActive(active).finally(() => { this.cancelling = undefined })
    return this.cancelling
  }

  private async cancelActive(active: object): Promise<void> {
    const client = await connect(this.target)
    try {
      if (this.active === active && !this.closed) {
        await queryRows(client, 'SELECT pg_catalog.pg_cancel_backend($1)', [(this.client as PgClientWithPid).processID])
      }
    } catch (error) {
      throw connectionError(error, this.target)
    } finally {
      await client.end()
    }
  }

  close(): Promise<void> {
    this.ended = true
    return this.closePromise ??= this.client.end()
  }
}

export async function open(target: ResolvedTarget): Promise<Session> {
  const client = await connect(target)
  try {
    if (target.statementTimeoutMs !== undefined) {
      await queryRows(client, "SELECT pg_catalog.set_config('statement_timeout', $1, false)", [String(target.statementTimeoutMs)])
    }
    if (target.readOnly) {
      await queryRows(client, 'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY')
    }
    const { rows } = await queryRows(client, 'SHOW server_version')
    return new PgSession(client, target, String(rows[0]?.[0] ?? ''))
  } catch (error) {
    await client.end()
    throw connectionError(error, target)
  }
}
