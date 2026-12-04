import type { Cell, Column, ConnectionConfig, ColumnInfo, IndexInfo, ForeignKeyInfo, SchemaInfo, ObjectKind, RawValue } from '../../shared/model.ts'
import type { ExportFormat, JobState, StatementResult } from '../../shared/protocol.ts'
import { formatValueText, fullValue, toCell } from '../../shared/format.ts'
import { matchesFilter, parseColumnFilter } from '../../shared/filters.ts'
import { splitStatements } from '../../shared/sql/index.ts'

export type FakeRequestHandler = (input: any) => unknown | Promise<unknown>
export const fakeWorkerHandlers = new Map<string, FakeRequestHandler>()

export const sampleConnections: ConnectionConfig[] = [
  { id: 'c-a1b2c3d4', name: 'Commerce · staging', driver: 'postgres', host: 'localhost', port: 5432, database: 'commerce', color: 'blue', readOnly: true, tls: { mode: 'disable' } },
  { id: 'c-e5f6a7b8', name: 'Analytics', driver: 'mysql', host: '127.0.0.1', port: 3306, database: 'analytics', color: 'purple', readOnly: false, tls: { mode: 'disable' } }
]

const schemaMap: Record<string, SchemaInfo[]> = {
  postgres: [{ name: 'public', isSystem: false }, { name: 'billing', isSystem: false }, { name: 'pg_catalog', isSystem: true }],
  mysql: [{ name: 'analytics', isSystem: false }, { name: 'events', isSystem: false }, { name: 'mysql', isSystem: true }],
  oracle: [{ name: 'APP', isSystem: false }, { name: 'REPORTS', isSystem: false }]
}

const objectMap = (schema: string) => ({
  tables: schema === 'billing' ? [{ name: 'invoices', comment: 'Invoices and payment state' }] : [{ name: 'users', comment: 'Application users' }, { name: 'orders', comment: 'Orders and fulfillment' }],
  views: [{ name: 'active_users' }],
  matviews: [{ name: 'daily_revenue' }]
})

const columns: ColumnInfo[] = [
  { name: 'id', type: 'bigint', nullable: false, isPrimaryKey: true, ordinal: 1, default: "nextval('users_id_seq'::regclass)" },
  { name: 'email', type: 'varchar(320)', nullable: false, ordinal: 2, comment: 'Unique sign-in address' },
  { name: 'display_name', type: 'text', nullable: true, ordinal: 3 },
  { name: 'note', type: 'text', nullable: false, ordinal: 4 },
  { name: 'created_at', type: 'timestamp with time zone', nullable: false, ordinal: 5, default: 'now()' },
  { name: 'active', type: 'boolean', nullable: false, ordinal: 6, default: 'true' },
  { name: 'payload', type: 'json', nullable: true, ordinal: 7 },
  { name: 'raw_bytes', type: 'bytea', nullable: true, ordinal: 8 }
]
const indexes: IndexInfo[] = [
  { name: 'users_pkey', columns: ['id'], unique: true, primary: true },
  { name: 'users_email_key', columns: ['email'], unique: true, primary: false }
]
const foreignKeys: ForeignKeyInfo[] = [
  { name: 'orders_user_id_fkey', columns: ['user_id'], refSchema: 'public', refTable: 'users', refColumns: ['id'] }
]
const ddlFor = (schema: string, name: string, kind: ObjectKind) => kind === 'table'
  ? `CREATE TABLE ${schema}.${name} (\n  id bigint PRIMARY KEY,\n  email varchar(320) NOT NULL,\n  display_name text,\n  note text NOT NULL,\n  created_at timestamptz NOT NULL DEFAULT now(),\n  active boolean NOT NULL DEFAULT true,\n  payload json,\n  raw_bytes bytea\n);`
  : `CREATE ${kind === 'matview' ? 'MATERIALIZED VIEW' : 'VIEW'} ${schema}.${name} AS\nSELECT id, email, created_at\nFROM ${schema}.users;`

type FakeResult = { columns: Column[]; rowCount: number; rowAt(index: number): RawValue[] }
type FakeJob = { state: JobState; cancelled: boolean }
type SortItem = { column: string | number; dir: 'asc' | 'desc' }
type FilterInput = { columns?: Record<string, string>; search?: string }
type FakeExport = { chunks: string[]; rows: number; truncated: boolean }

const demoRowCount = 5_000
const demoColumns: Column[] = columns.map(({ name, type, nullable, isPrimaryKey }) => ({ name, type, nullable, isPrimaryKey }))
const demoRows = Array.from({ length: demoRowCount }, (_, index) => makeRow(index))
const jobs = new Map<string, FakeJob>()
const results = new Map<string, FakeResult>()
const exports = new Map<string, FakeExport>()
const consoleSchemas = new Map<string, string | null>()
const localValues = new Map<string, Record<string, unknown>>()
const secretValues = new Map<string, { password?: string; sshPassword?: string; sshPassphrase?: string }>()
let sequence = 1

function makeRow(index: number): RawValue[] {
  const row = index + 1
  const name = `Member ${String(row).padStart(4, '0')}`
  const note = `A long preview note for ${name}. `.repeat(36).trim()
  return [
    row,
    `member.${String(row).padStart(4, '0')}@example.test`,
    row % 5 === 0 ? null : name,
    note,
    `2026-12-${String((row % 28) + 1).padStart(2, '0')}T09:30:00.000Z`,
    row % 3 !== 0,
    JSON.stringify({ id: row, plan: row % 2 ? 'standard' : 'pro', labels: ['preview', 'member'] }),
    Uint8Array.from({ length: 96 }, (_, offset) => (row * 13 + offset) % 256)
  ]
}

function compareValues(left: RawValue, right: RawValue): number {
  if (left === right) return 0
  if (left === null) return 1
  if (right === null) return -1
  const a = formatValueText(left)
  const b = formatValueText(right)
  const numericA = a.trim() ? Number(a) : NaN
  const numericB = b.trim() ? Number(b) : NaN
  if (Number.isFinite(numericA) && Number.isFinite(numericB)) return numericA - numericB
  return a < b ? -1 : a > b ? 1 : 0
}

function matchingIndexes(filter: FilterInput = {}, sort: SortItem[] = [], keyForColumn: (name: string | number) => number): number[] {
  const filters = Object.entries(filter.columns ?? {}).flatMap(([column, text]) => {
    const parsed = parseColumnFilter(text)
    const index = keyForColumn(column)
    return parsed && index >= 0 && index < demoColumns.length ? [{ index, parsed }] : []
  })
  const search = filter.search?.trim().toLocaleLowerCase()
  const indexes: number[] = []
  for (let index = 0; index < demoRows.length; index++) {
    const row = demoRows[index]!
    if (!filters.every(item => matchesFilter(row[item.index] ?? null, item.parsed))) continue
    if (search && !row.some(value => formatValueText(value).toLocaleLowerCase().includes(search))) continue
    indexes.push(index)
  }
  if (sort.length) {
    indexes.sort((leftIndex, rightIndex) => {
      const left = demoRows[leftIndex]!
      const right = demoRows[rightIndex]!
      for (const item of sort) {
        const index = keyForColumn(item.column)
        if (index < 0 || index >= demoColumns.length) continue
        const order = compareValues(left[index] ?? null, right[index] ?? null)
        if (order) return item.dir === 'asc' ? order : -order
      }
      return leftIndex - rightIndex
    })
  }
  return indexes
}

function resultPage(result: FakeResult, offset: number, limit: number, sort: SortItem[] = [], filter: FilterInput = {}, keyForColumn = (column: string | number) => Number(column)): { rows: Cell[][]; totalRows: number; filteredRows: number } {
  const indexes = matchingIndexes(filter, sort, keyForColumn)
  return {
    rows: indexes.slice(offset, offset + limit).map(index => result.rowAt(index).map(toCell)),
    totalRows: result.rowCount,
    filteredRows: indexes.length
  }
}

function fullCell(result: FakeResult, rowIndex: number, columnIndex: number) {
  if (!Number.isInteger(rowIndex) || rowIndex < 0 || rowIndex >= result.rowCount) throw new Error('Cell index is out of range')
  const row = result.rowAt(rowIndex)
  if (!row || columnIndex < 0 || columnIndex >= row.length) throw new Error('Cell index is out of range')
  return fullValue(row[columnIndex]!)
}

function snapshot(job: FakeJob): JobState {
  return {
    ...job.state,
    statements: job.state.statements.map(statement => ({ ...statement, range: [...statement.range] as [number, number], outcome: statement.outcome ? { ...statement.outcome } : null }))
  }
}

function postJob(job: FakeJob): void {
  window.dispatchEvent(new CustomEvent('dbx:fake-event', { detail: { name: 'query.update', payload: snapshot(job) } }))
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, milliseconds))
}

function rowOutcome(resultId: string): Extract<StatementResult['outcome'], { kind: 'rows' }> {
  return { kind: 'rows', resultId, columns: demoColumns, rowCount: demoRowCount, truncated: false }
}

function statementOutcome(job: FakeJob, statement: StatementResult, resultId: string): StatementResult['outcome'] {
  const sql = statement.sql.trim()
  if (job.state.statements.length >= 3) {
    if (statement.index === 0) {
      results.set(resultId, { columns: demoColumns, rowCount: demoRowCount, rowAt: index => demoRows[index] ?? [] })
      return rowOutcome(resultId)
    }
    if (statement.index === 1) return { kind: 'update', affected: 42 }
    if (statement.index === 2) {
      const position = Math.max(0, sql.search(/\b(fail|syntax_error)\b/i))
      return { kind: 'error', code: 'driver', message: 'Syntax error near FAIL (mock)', position }
    }
    return { kind: 'skipped' }
  }
  if (/\bselect\b/i.test(sql)) {
    results.set(resultId, { columns: demoColumns, rowCount: demoRowCount, rowAt: index => demoRows[index] ?? [] })
    return rowOutcome(resultId)
  }
  if (/\b(insert|update|delete|merge)\b/i.test(sql)) {
    return { kind: 'update', affected: 42 }
  }
  if (/\b(fail|syntax_error)\b/i.test(sql)) {
    const position = Math.max(0, sql.search(/\b(fail|syntax_error)\b/i))
    return { kind: 'error', code: 'driver', message: 'Syntax error near FAIL (mock)', position }
  }
  return { kind: 'ok' }
}

async function runJob(job: FakeJob): Promise<void> {
  await delay(120)
  if (job.cancelled) return
  postJob(job)
  const steps = job.state.statements.length
  for (let index = 0; index < steps; index++) {
    await delay(260)
    if (job.cancelled) return
    job.state.currentIndex = index
    const statement = job.state.statements[index]!
    const isScriptDemo = steps >= 3
    if (isScriptDemo && index > 2) statement.outcome = { kind: 'skipped' }
    else statement.outcome = statementOutcome(job, statement, `result-${sequence++}`)
    statement.elapsedMs = 238 + index * 17
    const hasError = statement.outcome?.kind === 'error'
    const complete = index === steps - 1 || hasError
    if (hasError && index + 1 < steps) {
      for (let skipped = index + 1; skipped < steps; skipped++) job.state.statements[skipped]!.outcome = { kind: 'skipped' }
    }
    job.state.state = complete ? (hasError ? 'error' : 'done') : 'running'
    postJob(job)
    if (complete) return
  }
  job.state.state = 'done'
  postJob(job)
}

function quoteCsv(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

function formatExport(columns: Column[], rows: RawValue[][], format: ExportFormat, tableName: string): string {
  if (format === 'csv') return [columns.map(column => quoteCsv(column.name)).join(','), ...rows.map(row => row.map(value => quoteCsv(formatValueText(value))).join(','))].join('\r\n') + '\r\n'
  if (format === 'json') return JSON.stringify(rows.map(row => Object.fromEntries(columns.map((column, index) => [column.name, row[index] instanceof Uint8Array ? formatValueText(row[index]!) : row[index] ?? null]))), null, 2)
  if (format === 'markdown') return [
    `| ${columns.map(column => column.name).join(' | ')} |`,
    `| ${columns.map(() => '---').join(' | ')} |`,
    ...rows.map(row => `| ${row.map(value => formatValueText(value).replaceAll('|', '\\|').replace(/\r?\n/g, '<br>')).join(' | ')} |`)
  ].join('\n') + '\n'
  const table = tableName.split('.').map(name => `"${name.replaceAll('"', '""')}"`).join('.')
  const names = columns.map(column => `"${column.name.replaceAll('"', '""')}"`).join(', ')
  return rows.map(row => `INSERT INTO ${table} (${names}) VALUES (${row.map(value => {
    if (value === null) return 'NULL'
    if (value instanceof Uint8Array) return `X'${formatValueText(value)}'`
    if (typeof value === 'number') return String(value)
    if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
    return `'${String(value).replaceAll("'", "''")}'`
  }).join(', ')});`).join('\n') + '\n'
}

function chunkText(text: string, maxBytes = 500_000): string[] {
  const chunks: string[] = []
  let current = ''
  let bytes = 0
  for (const character of text) {
    const point = character.codePointAt(0)!
    const size = point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4
    if (bytes && bytes + size > maxBytes) {
      chunks.push(current)
      current = ''
      bytes = 0
    }
    current += character
    bytes += size
  }
  if (current) chunks.push(current)
  return chunks
}

fakeWorkerHandlers.set('app.ping', () => ({ ok: true, version: '1.5.0-dev' }))
fakeWorkerHandlers.set('conn.test', ({ conn }: { conn: ConnectionConfig }) => ({ serverVersion: `${conn.driver === 'mysql' ? 'MySQL 8.4.0' : conn.driver === 'oracle' ? 'Oracle Database' : conn.driver === 'sqlite' ? 'SQLite' : 'PostgreSQL 16.2'} (mock)`, latencyMs: 23 }))
fakeWorkerHandlers.set('conn.getLocal', ({ connId }: { connId: string }) => {
  const secrets = secretValues.get(connId) ?? {}
  return { local: localValues.get(connId) ?? { user: 'demo' }, hasPassword: Boolean(secrets.password), hasSshPassword: Boolean(secrets.sshPassword), hasSshPassphrase: Boolean(secrets.sshPassphrase), secretsProtection: 'os-keyring' }
})
fakeWorkerHandlers.set('conn.saveLocal', ({ connId, local, secrets: updates }: { connId: string; local: Record<string, unknown>; secrets: { password?: string | null; sshPassword?: string | null; sshPassphrase?: string | null } }) => {
  localValues.set(connId, local)
  const current = { ...(secretValues.get(connId) ?? {}) }
  for (const key of ['password', 'sshPassword', 'sshPassphrase'] as const) {
    if (updates[key] === null) delete current[key]
    else if (typeof updates[key] === 'string') current[key] = updates[key]
  }
  secretValues.set(connId, current)
  return null
})
fakeWorkerHandlers.set('conn.setSessionPassword', ({ connId, password, save }: { connId: string; password: string; save: boolean }) => {
  if (save) {
    const current = secretValues.get(connId) ?? {}
    secretValues.set(connId, { ...current, password })
  }
  return null
})
fakeWorkerHandlers.set('conn.disconnect', () => null)
fakeWorkerHandlers.set('conn.forget', ({ connId }: { connId: string }) => { localValues.delete(connId); secretValues.delete(connId); return null })
fakeWorkerHandlers.set('meta.schemas', ({ conn }: { conn: ConnectionConfig }) => ({ schemas: schemaMap[conn.driver] ?? schemaMap.postgres, current: conn.driver === 'mysql' ? conn.database ?? null : conn.driver === 'oracle' ? 'APP' : conn.driver === 'sqlite' ? 'main' : 'public' }))
fakeWorkerHandlers.set('meta.objects', ({ schema }: { schema: string }) => objectMap(schema))
fakeWorkerHandlers.set('meta.columns', () => ({ columns, indexes, foreignKeys }))
fakeWorkerHandlers.set('meta.ddl', ({ schema, name, kind }: { schema: string; name: string; kind: ObjectKind }) => ({ ddl: ddlFor(schema, name, kind) }))
fakeWorkerHandlers.set('meta.completion', () => ({ schemas: { public: { users: columns.map(column => column.name) }, billing: { invoices: ['id', 'email', 'created_at'] } } }))
fakeWorkerHandlers.set('console.open', ({ conn, consoleId }: { conn: ConnectionConfig; consoleId: string }) => {
  const defaultSchema = conn.driver === 'mysql' ? conn.database ?? 'analytics' : conn.driver === 'oracle' ? 'APP' : conn.driver === 'sqlite' ? 'main' : 'public'
  const currentSchema = consoleSchemas.get(consoleId) ?? defaultSchema
  consoleSchemas.set(consoleId, currentSchema)
  return { currentSchema }
})
fakeWorkerHandlers.set('console.setSchema', ({ consoleId, schema }: { consoleId: string; schema: string }) => {
  consoleSchemas.set(consoleId, schema)
  return { currentSchema: schema }
})
fakeWorkerHandlers.set('console.close', ({ consoleId }: { consoleId: string }) => { consoleSchemas.delete(consoleId); return null })
fakeWorkerHandlers.set('query.start', ({ consoleId, conn, sql }: { consoleId: string; conn: ConnectionConfig; sql: string }) => {
  const jobId = `job-${sequence++}`
  const statements = splitStatements(sql, conn.driver as import('../../shared/sql/index.ts').Dialect).map((statement, index): StatementResult => ({
    index,
    sql: statement.text.slice(0, 200),
    range: [statement.start, statement.end],
    elapsedMs: 0,
    outcome: null
  }))
  const job: FakeJob = {
    cancelled: false,
    state: { jobId, consoleId, state: 'running', currentIndex: 0, statements }
  }
  jobs.set(jobId, job)
  void runJob(job)
  return { jobId }
})
fakeWorkerHandlers.set('query.status', ({ jobId }: { jobId: string }) => {
  const job = jobs.get(jobId)
  return job ? snapshot(job) : { jobId, consoleId: '', state: 'error', currentIndex: 0, statements: [] }
})
fakeWorkerHandlers.set('query.cancel', ({ jobId }: { jobId: string }) => {
  const job = jobs.get(jobId)
  if (job && job.state.state === 'running') {
    job.cancelled = true
    const currentIndex = job.state.statements[job.state.currentIndex]?.outcome
      ? job.state.currentIndex + 1
      : job.state.currentIndex
    job.state.currentIndex = Math.min(currentIndex, Math.max(0, job.state.statements.length - 1))
    const current = job.state.statements[job.state.currentIndex]
    if (current && !current.outcome) current.outcome = { kind: 'error', code: 'cancelled', message: 'Query cancelled' }
    for (let index = job.state.currentIndex + 1; index < job.state.statements.length; index++) job.state.statements[index]!.outcome = { kind: 'skipped' }
    job.state.state = 'cancelled'
    postJob(job)
  }
  return null
})
fakeWorkerHandlers.set('result.page', ({ resultId, offset, limit, sort, filter }: { resultId: string; offset: number; limit: number; sort?: SortItem[]; filter?: FilterInput }) => {
  const result = results.get(resultId)
  if (!result) return { rows: [], totalRows: 0, filteredRows: 0 }
  return resultPage(result, offset, limit, sort, filter)
})
fakeWorkerHandlers.set('result.cell', ({ resultId, row, col, sort, filter }: { resultId: string; row: number; col: number; sort?: SortItem[]; filter?: FilterInput }) => {
  const result = results.get(resultId)
  if (!result) return { value: null, kind: 'text' }
  const indexes = matchingIndexes(filter, sort, column => Number(column))
  return fullCell(result, indexes[row] ?? -1, col)
})
fakeWorkerHandlers.set('result.release', ({ resultId }: { resultId: string }) => { results.delete(resultId); return null })
fakeWorkerHandlers.set('table.page', ({ offset, limit, sort, filter }: { offset: number; limit: number; sort?: SortItem[]; filter?: FilterInput }) => {
  const result: FakeResult = { columns: demoColumns, rowCount: demoRowCount, rowAt: index => demoRows[index] ?? [] }
  const page = resultPage(result, offset, limit, sort, filter, column => demoColumns.findIndex(item => item.name === column))
  return { columns: demoColumns, rows: page.rows, hasMore: offset + page.rows.length < page.filteredRows }
})
fakeWorkerHandlers.set('table.count', ({ filter }: { filter?: FilterInput }) => ({ count: matchingIndexes(filter, [], column => demoColumns.findIndex(item => item.name === column)).length, exact: true }))
fakeWorkerHandlers.set('table.cell', ({ key, column }: { key: { pk: Record<string, string | number | null> } | { offset: number; sort?: SortItem[]; filter?: FilterInput }; column: string }) => {
  const columnIndex = demoColumns.findIndex(item => item.name === column)
  const rowIndex = 'pk' in key
    ? Number(key.pk.id ?? 0) - 1
    : matchingIndexes(key.filter, key.sort, item => demoColumns.findIndex(columnItem => columnItem.name === item))[key.offset] ?? -1
  return fullCell({ columns: demoColumns, rowCount: demoRowCount, rowAt: index => demoRows[index] ?? [] }, rowIndex, columnIndex)
})
fakeWorkerHandlers.set('export.start', ({ source, sort, filter, format, tableName }: { source: { resultId: string } | { conn: ConnectionConfig; schema: string; table: string }; sort?: SortItem[]; filter?: FilterInput; format: ExportFormat; tableName?: string }) => {
  const result = 'resultId' in source ? results.get(source.resultId) : { columns: demoColumns, rowCount: demoRowCount, rowAt: (index: number) => demoRows[index] ?? [] }
  const columns = result?.columns ?? demoColumns
  const indexes = matchingIndexes(filter, sort, column => typeof column === 'number' ? column : demoColumns.findIndex(item => item.name === column))
  const rows = indexes.slice(0, demoRowCount).map(index => result?.rowAt(index) ?? makeRow(index))
  const text = formatExport(columns, rows, format, tableName ?? ('table' in source ? source.table : 'result'))
  const exportId = `export-${sequence++}`
  const chunks = chunkText(text)
  exports.set(exportId, { chunks, rows: rows.length, truncated: false })
  return { exportId, bytes: new TextEncoder().encode(text).length, chunks: chunks.length, rows: rows.length, truncated: false }
})
fakeWorkerHandlers.set('export.chunk', ({ exportId, index }: { exportId: string; index: number }) => ({ data: exports.get(exportId)?.chunks[index] ?? '' }))
