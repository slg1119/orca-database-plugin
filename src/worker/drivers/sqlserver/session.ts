import { Connection, Request, TYPES } from 'tedious'
import type { ConnectionConfiguration } from 'tedious'
import type { SecureContextOptions } from 'node:tls'
import type { ExecOptions, ExecOutcome, ResolvedTarget, Session } from '../driver.ts'
import { connectionError } from './errors.ts'
import { columnFromMetadata, toRawValue } from './values.ts'
import type { SqlServerMetadata } from './values.ts'
import { installExactValueParser } from './exact-parser.ts'

installExactValueParser()

type ActiveRequest = { request: Request; done: Promise<ExecOutcome> }

export function connectionConfig(target: ResolvedTarget): ConnectionConfiguration {
  const verify = target.tls.mode === 'verify-ca' || target.tls.mode === 'verify-full'
  const cryptoOptions = verify && target.tls.ca ? { ca: target.tls.ca } : {}
  return {
    server: target.host,
    authentication: {
      type: 'default',
      options: { userName: target.user ?? '', password: target.password ?? '' }
    },
    options: {
      port: target.port,
      ...(target.database ? { database: target.database } : {}),
      connectTimeout: target.connectTimeoutMs,
      requestTimeout: target.statementTimeoutMs ?? 0,
      encrypt: target.tls.mode !== 'disable',
      trustServerCertificate: target.tls.mode === 'require',
      ...(target.tls.mode !== 'disable' ? {
        serverName: target.originalHost,
        cryptoCredentialsDetails: cryptoOptions as SecureContextOptions & { checkServerIdentity?: () => undefined }
      } : {}),
      readOnlyIntent: target.readOnly,
      useColumnNames: false,
      appName: 'Orca DB Explorer'
    }
  }
}

function metadataList(value: unknown): SqlServerMetadata[] {
  if (Array.isArray(value)) return value as SqlServerMetadata[]
  return value && typeof value === 'object' ? Object.values(value) as SqlServerMetadata[] : []
}

function isCancelled(error: unknown): boolean {
  const code = error && typeof error === 'object' ? String((error as { code?: unknown }).code ?? '') : ''
  return code === 'ECANCEL' || code === 'ABORT_ERR' || /cancelled|canceled/i.test(error instanceof Error ? error.message : '')
}

class SqlServerSession implements Session {
  serverVersion: string
  private readonly connection: Connection
  private readonly target: ResolvedTarget
  private active?: ActiveRequest
  private ended = false

  constructor(connection: Connection, target: ResolvedTarget, serverVersion: string) {
    this.connection = connection
    this.target = target
    this.serverVersion = serverVersion
    connection.on('end', () => { this.ended = true })
    connection.on('error', () => {})
  }

  get closed(): boolean { return this.ended }

  async execute(sql: string, options: ExecOptions): Promise<ExecOutcome> {
    if (this.closed) throw new Error('SQL Server session is closed')
    if (this.active) throw new Error('SQL Server session already has a running statement')
    if (!Number.isSafeInteger(options.maxRows) || options.maxRows < 0) throw new RangeError('Invalid SQL Server maxRows')

    let resolveDone!: (outcome: ExecOutcome) => void
    let rejectDone!: (error: unknown) => void
    const done = new Promise<ExecOutcome>((resolve, reject) => { resolveDone = resolve; rejectDone = reject })
    let columns: SqlServerMetadata[] = []
    let hasColumns = false
    const rows: import('../../../shared/model.ts').RawValue[][] = []
    let affected = 0
    let truncated = false
    let request!: Request

    request = new Request(sql, error => {
      if (this.active?.request === request) this.active = undefined
      if (truncated && isCancelled(error)) {
        resolveDone({ kind: 'rows', columns: columns.map(columnFromMetadata), rows: rows.slice(0, options.maxRows), truncated: true })
      } else if (error) {
        rejectDone(connectionError(error, this.target))
      } else if (hasColumns) {
        resolveDone({ kind: 'rows', columns: columns.map(columnFromMetadata), rows: rows.slice(0, options.maxRows), truncated })
      } else if (affected > 0) {
        resolveDone({ kind: 'update', affected })
      } else {
        resolveDone({ kind: 'ok' })
      }
    })

    request.on('columnMetadata', value => {
      if (!hasColumns) {
        columns = metadataList(value)
        hasColumns = true
      }
    })
    request.on('row', value => {
      const row = Array.isArray(value) ? value as { value?: unknown }[] : []
      if (rows.length <= options.maxRows) {
        rows.push(row.map((field, index) => toRawValue(field?.value, String(columns[index]?.type?.name ?? ''))))
      }
      if (!truncated && rows.length > options.maxRows) {
        truncated = true
        request.cancel()
      }
    })
    request.on('done', rowCount => { if (typeof rowCount === 'number') affected = rowCount })
    request.on('doneInProc', rowCount => { if (typeof rowCount === 'number') affected = rowCount })
    request.on('error', () => {})

    for (const [index, value] of (options.params ?? []).entries()) {
      const name = 'p' + (index + 1)
      if (typeof value === 'number' && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647) {
        request.addParameter(name, TYPES.Int, value)
      } else if (typeof value === 'number' && Number.isSafeInteger(value)) {
        request.addParameter(name, TYPES.BigInt, String(value))
      } else {
        request.addParameter(name, TYPES.NVarChar, value == null ? null : String(value))
      }
    }

    this.active = { request, done }
    try {
      if (options.params?.length) this.connection.execSql(request)
      else this.connection.execSqlBatch(request)
    } catch (error) {
      this.active = undefined
      rejectDone(connectionError(error, this.target))
    }
    return done
  }

  async cancel(): Promise<void> {
    const active = this.active
    if (!active || this.closed) return
    active.request.cancel()
    await active.done.then(() => undefined, () => undefined)
  }

  async close(): Promise<void> {
    if (this.ended) return
    this.ended = true
    if (this.active) this.active.request.cancel()
    this.connection.close()
  }
}

export async function open(target: ResolvedTarget): Promise<Session> {
  const connection = new Connection(connectionConfig(target))
  connection.on('error', () => {})
  await new Promise<void>((resolve, reject) => {
    connection.once('connect', error => error ? reject(connectionError(error, target)) : resolve())
    connection.connect()
  }).catch(error => {
    connection.close()
    throw error
  })
  const session = new SqlServerSession(connection, target, '')
  try {
    const version = await session.execute(
      "SELECT CONVERT(nvarchar(128), SERVERPROPERTY('ProductVersion'))",
      { maxRows: 1 }
    )
    session.serverVersion = version.kind === 'rows' ? String(version.rows[0]?.[0] ?? '') : ''
    return session
  } catch (error) {
    await session.close()
    throw error
  }
}
