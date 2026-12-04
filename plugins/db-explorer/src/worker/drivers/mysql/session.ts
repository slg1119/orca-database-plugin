import type { Connection, FieldPacket, QueryValues, ResultSetHeader } from 'mysql2'
import type { Column, RawValue } from '../../../shared/model.ts'
import type { ExecOptions, ExecOutcome, ResolvedTarget, Session } from '../driver.ts'
import { connect, destroyConnection } from './connection.ts'
import { contextualError } from './errors.ts'
import { columnFromField, convertValue } from './values.ts'

type RunningQuery = {
  finished: boolean
  cancelled: boolean
  cancellation?: Promise<void>
  abort: AbortController
}

// Ignore comments and quoted values while checking the command to classify its
// OK packet. MySQL uses the same packet shape for DML and DDL.
function isDml(sql: string): boolean {
  const tokens = sql.match(/\/\*[\s\S]*?\*\/|--(?=\s)[^\r\n]*|#[^\r\n]*|'(?:\\[\s\S]|''|[^'])*'|"(?:\\[\s\S]|""|[^"])*"|`(?:``|[^`])*`|[A-Za-z_][A-Za-z_0-9]*|[()]/g) ?? []
  let depth = 0
  let withClause = false
  for (const token of tokens) {
    if (token === '(') { depth++; continue }
    if (token === ')') { depth--; continue }
    if (depth || !/^[A-Za-z_]/.test(token)) continue
    const keyword = token.toUpperCase()
    if (keyword === 'WITH') { withClause = true; continue }
    if (['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'LOAD'].includes(keyword)) return true
    if (!withClause || keyword === 'SELECT' || keyword === 'TABLE' || keyword === 'VALUES') return false
  }
  return false
}

function rowQuery(
  connection: Connection,
  sql: string,
  options: ExecOptions,
  onLimit?: () => Promise<void>,
  signal?: AbortSignal
): Promise<ExecOutcome> {
  return new Promise((resolve, reject) => {
    let columns: Column[] | undefined
    let header: ResultSetHeader | undefined
    let firstResult = true
    let seenFields = false
    let truncated = false
    let limitRequested = false
    let limitInterrupt: Promise<void> | undefined
    let settled = false
    const rows: RawValue[][] = []
    // The event API streams result packets without mysql2 accumulating the full result.
    const query = connection.query({ sql, rowsAsArray: true, values: options.params as QueryValues | undefined })
    query.on('fields', (fields: FieldPacket[] | undefined) => {
      if (seenFields) firstResult = false
      seenFields = true
      if (firstResult && fields) columns = fields.map(columnFromField)
    })
    query.on('result', (result: unknown) => {
      if (!firstResult) return
      if (!Array.isArray(result)) {
        header = result as ResultSetHeader
      } else if (rows.length < options.maxRows) {
        rows.push(result.map(convertValue))
      } else if (!limitRequested) {
        truncated = true
        limitRequested = true
        limitInterrupt = onLimit?.()
        if (limitInterrupt) void limitInterrupt.catch(fail)
      }
    })
    function cleanup(): void {
      connection.removeListener('error', fail)
      connection.removeListener('end', disconnected)
      signal?.removeEventListener('abort', aborted)
    }
    function finish(): void {
      if (settled) return
      settled = true
      cleanup()
      if (columns) resolve({ kind: 'rows', columns, rows, truncated })
      else if (isDml(sql)) resolve({ kind: 'update', affected: header?.affectedRows ?? 0 })
      else resolve({ kind: 'ok' })
    }
    function finishAfterLimitInterrupt(): void {
      if (limitInterrupt) void limitInterrupt.then(finish, fail)
      else finish()
    }
    function fail(error: unknown): void {
      if (settled) return
      settled = true
      cleanup()
      reject(error)
    }
    function disconnected(): void {
      fail(Object.assign(new Error('MySQL connection lost'), { code: 'PROTOCOL_CONNECTION_LOST' }))
    }
    function aborted(): void {
      fail(new Error('MySQL session closed'))
    }
    // Network errors in mysql2's event API can bubble to the connection.
    connection.once('error', fail)
    connection.once('end', disconnected)
    signal?.addEventListener('abort', aborted, { once: true })
    query.on('error', error => {
      const errno = (error as { errno?: number } | null)?.errno
      if (limitRequested && errno === 1317) finishAfterLimitInterrupt()
      else fail(error)
    })
    query.on('end', () => {
      if (limitRequested) finishAfterLimitInterrupt()
      else finish()
    })
  })
}

class MysqlSession implements Session {
  readonly serverVersion: string
  private readonly connection: Connection
  private readonly target: ResolvedTarget
  private active?: RunningQuery
  private ended = false

  constructor(connection: Connection, target: ResolvedTarget, serverVersion: string) {
    this.connection = connection
    this.target = target
    this.serverVersion = serverVersion
  }

  get closed(): boolean {
    return this.ended || this.connection.state === 'disconnected' || this.connection.state === 'error'
  }

  async execute(sql: string, options: ExecOptions): Promise<ExecOutcome> {
    if (this.closed) throw new Error('MySQL session is closed')
    if (this.active) throw new Error('MySQL session already has a running statement')
    const running: RunningQuery = { finished: false, cancelled: false, abort: new AbortController() }
    this.active = running
    try {
      const outcome = await rowQuery(this.connection, sql, options, () => this.requestInterrupt(running), running.abort.signal)
      await running.cancellation?.catch(() => {})
      // MySQL may return SLEEP's value 1 when KILL QUERY interrupts it.
      if (running.cancelled) throw Object.assign(new Error('Query execution was interrupted'), { errno: 1317 })
      return outcome
    } catch (error) {
      throw contextualError(error, this.target)
    } finally {
      running.finished = true
      await running.cancellation?.catch(() => {})
      this.active = undefined
    }
  }

  async cancel(): Promise<void> {
    const running = this.active
    if (!running || running.finished) return
    running.cancelled = true
    await this.requestInterrupt(running)
  }

  private requestInterrupt(running: RunningQuery): Promise<void> {
    if (!running.cancellation) running.cancellation = this.interrupt(running)
    return running.cancellation
  }

  private async interrupt(running: RunningQuery): Promise<void> {
    let side: Connection | undefined
    try {
      side = await connect({ ...this.target, database: undefined })
      if (running.finished || this.closed) return
      // Only a server-issued integer thread ID is interpolated.
      const id = this.connection.threadId
      if (!Number.isSafeInteger(id) || id < 0) throw new Error('Invalid MySQL thread ID')
      await rowQuery(side, 'KILL QUERY ' + id, { maxRows: 0 })
    } catch (error) {
      throw contextualError(error, this.target)
    } finally {
      if (side) destroyConnection(side)
    }
  }

  async close(): Promise<void> {
    if (this.ended) return
    this.ended = true
    // Close also settles any active query instead of queueing QUIT behind it.
    if (this.active || this.connection.state === 'error' || this.connection.state === 'disconnected') {
      this.active?.abort.abort()
      destroyConnection(this.connection)
      return
    }
    await new Promise<void>((resolve, reject) => {
      this.connection.end(error => error ? reject(contextualError(error, this.target)) : resolve())
    })
  }
}

export async function open(target: ResolvedTarget): Promise<Session> {
  const connection = await connect(target)
  try {
    if (target.readOnly) {
      await rowQuery(connection, 'SET SESSION TRANSACTION READ ONLY', { maxRows: 0 })
    }
    if (target.statementTimeoutMs !== undefined) {
      await rowQuery(connection, 'SET SESSION max_execution_time = ?', { maxRows: 0, params: [target.statementTimeoutMs] })
    }
    const version = await rowQuery(connection, 'SELECT VERSION()', { maxRows: 1 })
    if (version.kind !== 'rows' || typeof version.rows[0]?.[0] !== 'string') {
      throw new Error('MySQL server version unavailable')
    }
    return new MysqlSession(connection, target, version.rows[0][0])
  } catch (error) {
    destroyConnection(connection)
    throw contextualError(error, target)
  }
}
