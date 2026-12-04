import { createClient } from '@clickhouse/client'
import { Agent } from 'node:https'
import { classify } from '../../../shared/sql/classify.ts'
import type { ExecOptions, ExecOutcome, ResolvedTarget, Session } from '../driver.ts'
import { connectionError } from './errors.ts'
import { columnFromMetadata, toRawValue } from './values.ts'

type ResponseJson = {
  meta?: { name: string; type: string }[]
  data?: unknown[][]
  rows?: number | string
}
type ActiveQuery = { id: string; controller: AbortController; cancelled: boolean; finished: Promise<void>; finish(): void }

let nextQueryId = 1

function hostForUrl(host: string): string {
  return host.includes(':') && !host.startsWith('[') ? '[' + host + ']' : host
}

function clientId(): string {
  return 'dbx-' + Date.now().toString(36) + '-' + nextQueryId++
}

function jsonWithExactNumbers(text: string): unknown {
  let output = ''
  let inString = false
  let escaped = false
  for (let index = 0; index < text.length;) {
    const char = text[index]!
    if (inString) {
      output += char
      index++
      if (escaped) escaped = false
      else if (char === '\\') escaped = true
      else if (char === '"') inString = false
      continue
    }
    if (char === '"') {
      inString = true
      output += char
      index++
      continue
    }
    const previous = text[index - 1]
    if ((char === '-' || (char >= '0' && char <= '9'))
        && (index === 0 || previous === ':' || previous === ',' || previous === '[' || previous === ' ' || previous === '\n' || previous === '\r')) {
      let end = index + 1
      while (end < text.length && /[0-9.eE+-]/.test(text[end]!)) end++
      const token = text.slice(index, end)
      if (/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/.test(token)) {
        output += JSON.stringify(token)
        index = end
        continue
      }
    }
    output += char
    index++
  }
  return JSON.parse(output) as unknown
}

function paramsObject(values: unknown[] = []): Record<string, unknown> {
  return Object.fromEntries(values.map((value, index) => ['p' + (index + 1), value]))
}

function boundedSelect(sql: string, maxRows: number): string | null {
  const first = /^\s*(?:WITH\b[\s\S]*?\bSELECT\b|SELECT|VALUES|TABLE)\b/i.exec(sql)
  if (!first || /\bFORMAT\s+[A-Z0-9_]+\s*;?\s*$/i.test(sql)) return null
  const body = sql.trim().replace(/;\s*$/, '')
  return 'SELECT * FROM (' + body + ') AS dbx_result LIMIT ' + (maxRows + 1)
}

function settings(target: ResolvedTarget): Record<string, number | string> {
  return target.readOnly ? { readonly: '1' } : {}
}

function commandSettings(target: ResolvedTarget, sql: string): Record<string, number | string> {
  if (target.readOnly && /^\s*USE\b/i.test(sql)) return {}
  return settings(target)
}

function httpsAgent(target: ResolvedTarget): Agent | undefined {
  if (target.tls.mode === 'disable') return undefined
  const verify = target.tls.mode === 'verify-ca' || target.tls.mode === 'verify-full'
  return new Agent({
    rejectUnauthorized: verify,
    ...(verify && target.tls.ca ? { ca: target.tls.ca } : {}),
    servername: target.originalHost,
    ...(target.tls.mode === 'verify-ca' ? { checkServerIdentity: () => undefined } : {})
  })
}

function httpClient(target: ResolvedTarget, sessionId: string, agent?: Agent): ReturnType<typeof createClient> {
  const scheme = target.tls.mode === 'disable' ? 'http' : 'https'
  return createClient({
    url: scheme + '://' + hostForUrl(target.host) + ':' + target.port,
    username: target.user ?? 'default',
    password: target.password ?? '',
    database: target.database ?? 'default',
    request_timeout: target.statementTimeoutMs ?? 0,
    application: 'Orca DB Explorer',
    session_id: sessionId,
    ...(agent ? { http_agent: agent } : {})
  })
}

class ClickHouseSession implements Session {
  serverVersion = ''
  private readonly client: ReturnType<typeof createClient>
  private readonly target: ResolvedTarget
  private readonly sessionId: string
  private readonly agent?: Agent
  private active?: ActiveQuery
  private ended = false

  constructor(target: ResolvedTarget) {
    this.target = target
    this.sessionId = clientId()
    this.agent = httpsAgent(target)
    this.client = httpClient(target, this.sessionId, this.agent)
  }

  get closed(): boolean { return this.ended }

  async execute(sql: string, options: ExecOptions): Promise<ExecOutcome> {
    if (this.closed) throw new Error('ClickHouse session is closed')
    if (this.active) throw new Error('ClickHouse session already has a running statement')
    if (!Number.isSafeInteger(options.maxRows) || options.maxRows < 0) throw new RangeError('Invalid ClickHouse maxRows')
    const id = clientId()
    let finish!: () => void
    const finished = new Promise<void>(resolve => { finish = resolve })
    const active: ActiveQuery = { id, controller: new AbortController(), cancelled: false, finished, finish }
    this.active = active
    try {
      if (classify(sql, 'clickhouse') !== 'read') {
        const result = await this.client.command({
          query: sql,
          query_id: id,
          query_params: paramsObject(options.params),
          abort_signal: active.controller.signal,
          session_id: this.sessionId,
          clickhouse_settings: commandSettings(this.target, sql)
        })
        const written = Number((result as unknown as { summary?: { written_rows?: number } }).summary?.written_rows ?? 0)
        return written > 0 ? { kind: 'update', affected: written } : { kind: 'ok' }
      }

      const bounded = boundedSelect(sql, options.maxRows)
      const query = bounded ?? sql
      const result = await this.client.query({
        query,
        format: 'JSONCompact',
        query_id: id,
        query_params: paramsObject(options.params),
        abort_signal: active.controller.signal,
        session_id: this.sessionId,
        clickhouse_settings: settings(this.target)
      })
      const payload = jsonWithExactNumbers(await result.text()) as ResponseJson
      const metadata = payload.meta ?? []
      const columns = metadata.map(columnFromMetadata)
      const sourceRows = payload.data ?? []
      const rows = sourceRows.slice(0, options.maxRows).map(row =>
        metadata.map((column, index) => toRawValue(row[index], column.type))
      )
      const reportedRows = Number(payload.rows ?? sourceRows.length)
      return { kind: 'rows', columns, rows, truncated: reportedRows > options.maxRows || sourceRows.length > options.maxRows }
    } catch (error) {
      if (active.cancelled || active.controller.signal.aborted) throw Object.assign(new Error('Query cancelled'), { code: 'AbortError' })
      throw connectionError(error, this.target)
    } finally {
      if (this.active === active) this.active = undefined
      active.finish()
    }
  }

  async cancel(): Promise<void> {
    const active = this.active
    if (!active || this.closed) return
    active.cancelled = true
    active.controller.abort(new Error('Query cancelled'))
    const killSessionId = clientId()
    const killer = httpClient(this.target, killSessionId, this.agent)
    try {
      await killer.command({
        query: 'KILL QUERY WHERE query_id={query_id:String} SYNC',
        query_params: { query_id: active.id },
        query_id: clientId(),
        session_id: killSessionId
      })
    } catch {
      // Aborting the HTTP request is sufficient if the server no longer knows this query id.
    } finally {
      await killer.close()
    }
    await active.finished
  }

  async close(): Promise<void> {
    if (this.ended) return
    this.ended = true
    if (this.active) {
      this.active.cancelled = true
      this.active.controller.abort(new Error('Session closed'))
    }
    await this.client.close()
    this.agent?.destroy()
  }
}

export async function open(target: ResolvedTarget): Promise<Session> {
  const session = new ClickHouseSession(target)
  try {
    const version = await session.execute('SELECT version()', { maxRows: 1 })
    if (version.kind === 'rows') session.serverVersion = String(version.rows[0]?.[0] ?? '')
    return session
  } catch (error) {
    await session.close()
    throw error
  }
}
