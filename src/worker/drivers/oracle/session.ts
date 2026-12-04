import type { ExecOptions, ExecOutcome, ResolvedTarget, Session } from '../driver.ts'
import type { OracleConnection } from './native.ts'
import { oracledb } from './native.ts'
import { columnFromMetadata, fetchTypeHandler, temporalText, toRawValue } from './values.ts'
import { safeError } from './errors.ts'

export function sessionSetupSql(_readOnly: boolean): string[] {
  return [
    "ALTER SESSION SET NLS_DATE_FORMAT='YYYY-MM-DD HH24:MI:SS' NLS_TIMESTAMP_FORMAT='YYYY-MM-DD HH24:MI:SS.FF' NLS_TIMESTAMP_TZ_FORMAT='YYYY-MM-DD HH24:MI:SS.FF TZH:TZM'",
  ]
}

function leadingSql(sql: string): string {
  return sql.replace(/^\s*(?:(?:--[^\n]*(?:\n|$))|(?:\/\*[\s\S]*?\*\/))\s*/g, '')
}

export function normalizeSql(sql: string): string {
  const trimmed = sql.trim()
  const leading = leadingSql(trimmed).toUpperCase()
  const plsql = /^(?:DECLARE\b|BEGIN\b|CREATE\s+(?:OR\s+REPLACE\s+)?(?:PROCEDURE|FUNCTION|PACKAGE|TRIGGER|TYPE)\b)/.test(leading)
  return plsql ? trimmed : trimmed.replace(/;+\s*$/, '')
}

function isRows(result: ExecOutcome): result is Extract<ExecOutcome, { kind: 'rows' }> {
  return result.kind === 'rows'
}

export function makeSession(connection: OracleConnection, target: ResolvedTarget): Session {
  let closed = false
  let running = false
  return {
    get serverVersion() { return connection.oracleServerVersionString },
    get closed() { return closed },
    async execute(sql: string, options: ExecOptions): Promise<ExecOutcome> {
      if (closed) throw new Error('Oracle session is closed')
      if (running) throw new Error('An Oracle statement is already running on this session')
      running = true
      try {
        const normalized = normalizeSql(sql)
        const maxRows = Math.max(0, Math.floor(options.maxRows))
        const result = await connection.execute(normalized, options.params ?? [], {
          resultSet: true,
          outFormat: oracledb.OUT_FORMAT_ARRAY,
          fetchTypeHandler,
          autoCommit: target.purpose === 'console',
        })
        if (!result.resultSet) {
          if (/^(INSERT|UPDATE|DELETE|MERGE)\b/i.test(leadingSql(normalized))) {
            return { kind: 'update', affected: result.rowsAffected ?? 0 }
          }
          return { kind: 'ok' }
        }
        const cursor = result.resultSet
        for (const metadata of cursor.metaData) {
          const type = (metadata.dbTypeName ?? metadata.dbType.columnTypeName).toUpperCase()
          if (type === 'DATE' || type.startsWith('TIMESTAMP')) {
            metadata.converter = value => temporalText(value, type)
          }
        }
        try {
          const fetched = await cursor.getRows(maxRows + 1)
          const truncated = fetched.length > maxRows
          const rows = (truncated ? fetched.slice(0, maxRows) : fetched)
            .map(row => row.map(toRawValue))
          return {
            kind: 'rows',
            columns: cursor.metaData.map(columnFromMetadata),
            rows,
            truncated,
          }
        } finally {
          await cursor.close()
        }
      } catch (error) {
        throw safeError(error, target)
      } finally {
        running = false
      }
    },
    async cancel() {
      if (!closed && running) await connection.breakExecution()
    },
    async close() {
      if (closed) return
      closed = true
      await connection.close()
    },
  }
}

export async function openConnection(target: ResolvedTarget): Promise<Session> {
  let connection: OracleConnection | undefined
  try {
    connection = await oracledb.getConnection(buildConnectionOptions(target))
    connection.callTimeout = target.purpose === 'meta' ? target.statementTimeoutMs ?? 30_000 : 0
    const session = makeSession(connection, target)
    for (const sql of sessionSetupSql(target.readOnly)) await session.execute(sql, { maxRows: 0 })
    return session
  } catch (error) {
    await connection?.close().catch(() => undefined)
    throw safeError(error, target)
  }
}

function tlsConnectString(target: ResolvedTarget): string {
  const original = target.connectString
  let connectString = original ?? (
    target.oracleSid
      ? `(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=${target.host})(PORT=${target.port}))(CONNECT_DATA=(SID=${target.database ?? ''})))`
      : `${target.host}:${target.port}/${target.database ?? ''}`
  )
  if (target.tls.mode === 'disable') return connectString
  if (connectString.startsWith('(')) {
    connectString = connectString.replace(/PROTOCOL\s*=\s*TCP/i, 'PROTOCOL=TCPS')
    const dnMatch = target.tls.mode === 'verify-full' ? 'ON' : 'OFF'
    const serverDn = target.tls.mode === 'verify-full' && target.originalHost
      ? `(SSL_SERVER_CERT_DN=CN=${target.originalHost})` : ''
    const close = connectString.lastIndexOf(')')
    return close >= 0
      ? connectString.slice(0, close) + `(SSL_SERVER_DN_MATCH=${dnMatch})${serverDn}` + connectString.slice(close)
      : connectString
  }
  if (connectString.startsWith('tcps://')) return connectString
  if (connectString.startsWith('tcp://')) return connectString.replace(/^tcp:/, 'tcps:')
  return 'tcps://' + connectString.replace(/^\/+/, '')
}

export function buildConnectionOptions(target: ResolvedTarget): Record<string, unknown> {
  const options: Record<string, unknown> = {
    user: target.user ?? '',
    password: target.password ?? '',
    connectString: tlsConnectString(target),
    connectTimeout: Math.max(1, Math.ceil(target.connectTimeoutMs / 1000)),
    transportConnectTimeout: Math.max(1, Math.ceil(target.connectTimeoutMs / 1000)),
  }
  if (target.tls.walletDir) options.walletLocation = target.tls.walletDir
  if (target.tls.mode !== 'disable') {
    options.sslServerDNMatch = target.tls.mode === 'verify-full'
    if (target.tls.mode === 'verify-full' && target.originalHost) {
      options.sslServerCertDN = 'CN=' + target.originalHost
    }
  }
  return options
}
