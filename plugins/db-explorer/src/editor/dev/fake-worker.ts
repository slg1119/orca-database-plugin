import type { Cell, Column, ConnectionConfig, ColumnInfo, IndexInfo, ForeignKeyInfo, SchemaInfo, ObjectKind } from '../../shared/model.ts'
import type { JobState } from '../../shared/protocol.ts'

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
  { name: 'created_at', type: 'timestamp with time zone', nullable: false, ordinal: 4, default: 'now()' },
  { name: 'active', type: 'boolean', nullable: false, ordinal: 5, default: 'true' }
]
const indexes: IndexInfo[] = [
  { name: 'users_pkey', columns: ['id'], unique: true, primary: true },
  { name: 'users_email_key', columns: ['email'], unique: true, primary: false }
]
const foreignKeys: ForeignKeyInfo[] = [
  { name: 'orders_user_id_fkey', columns: ['user_id'], refSchema: 'public', refTable: 'users', refColumns: ['id'] }
]
const ddlFor = (schema: string, name: string, kind: ObjectKind) => kind === 'table'
  ? `CREATE TABLE ${schema}.${name} (\n  id bigint PRIMARY KEY,\n  email varchar(320) NOT NULL,\n  created_at timestamptz NOT NULL DEFAULT now()\n);`
  : `CREATE ${kind === 'matview' ? 'MATERIALIZED VIEW' : 'VIEW'} ${schema}.${name} AS\nSELECT id, email, created_at\nFROM ${schema}.users;`

const jobs = new Map<string, JobState>()
const results = new Map<string, { columns: Column[]; rows: Cell[][] }>()
const localValues = new Map<string, Record<string, unknown>>()
const secretValues = new Map<string, { password?: string; sshPassword?: string; sshPassphrase?: string }>()
let sequence = 1

function makeRows(count: number): Cell[][] {
  return Array.from({ length: count }, (_, index) => {
    const row = index + 1
    return [row, `member.${String(row).padStart(3, '0')}@example.test`, `Member ${row}`, `2026-12-${String((row % 28) + 1).padStart(2, '0')}T09:30:00.000Z`, row % 3 !== 0]
  })
}

fakeWorkerHandlers.set('app.ping', () => ({ ok: true, version: '0.1.0-dev' }))
fakeWorkerHandlers.set('conn.test', ({ conn }: { conn: ConnectionConfig }) => ({ serverVersion: conn.driver === 'mysql' ? '8.4.0 (mock)' : 'PostgreSQL 16.2 (mock)', latencyMs: 23 }))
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
fakeWorkerHandlers.set('meta.schemas', ({ conn }: { conn: ConnectionConfig }) => ({ schemas: schemaMap[conn.driver] ?? schemaMap.postgres, current: conn.driver === 'mysql' ? conn.database ?? null : 'public' }))
fakeWorkerHandlers.set('meta.objects', ({ schema }: { schema: string }) => objectMap(schema))
fakeWorkerHandlers.set('meta.columns', () => ({ columns, indexes, foreignKeys }))
fakeWorkerHandlers.set('meta.ddl', ({ schema, name, kind }: { schema: string; name: string; kind: ObjectKind }) => ({ ddl: ddlFor(schema, name, kind) }))
fakeWorkerHandlers.set('meta.completion', () => ({ schemas: { public: { users: ['id', 'email', 'display_name', 'created_at'] } } }))
fakeWorkerHandlers.set('console.open', () => ({ currentSchema: 'public' }))
fakeWorkerHandlers.set('console.setSchema', ({ schema }: { schema: string }) => ({ currentSchema: schema }))
fakeWorkerHandlers.set('console.close', () => null)
fakeWorkerHandlers.set('query.start', ({ consoleId, sql }: { consoleId: string; sql: string }) => {
  const jobId = `job-${sequence++}`
  const resultId = `result-${sequence++}`
  const hasRows = /\bselect\b/i.test(sql)
  const columns: Column[] = hasRows ? [
    { name: 'id', type: 'bigint', nullable: false, isPrimaryKey: true },
    { name: 'email', type: 'varchar(320)', nullable: false },
    { name: 'display_name', type: 'text', nullable: true },
    { name: 'created_at', type: 'timestamptz', nullable: false },
    { name: 'active', type: 'boolean', nullable: false }
  ] : []
  const outcome = hasRows ? { kind: 'rows' as const, resultId, columns, rowCount: 120, truncated: false } : { kind: 'update' as const, affected: 1 }
  const state: JobState = { jobId, consoleId, state: 'done', currentIndex: 0, statements: [{ index: 0, sql: sql.slice(0, 200), range: [0, sql.length], elapsedMs: 14, outcome }] }
  if (hasRows) results.set(resultId, { columns, rows: makeRows(120) })
  jobs.set(jobId, state)
  queueMicrotask(() => window.dispatchEvent(new CustomEvent('dbx:fake-event', { detail: { name: 'query.update', payload: state } })))
  return { jobId }
})
fakeWorkerHandlers.set('query.status', ({ jobId }: { jobId: string }) => jobs.get(jobId) ?? { jobId, consoleId: '', state: 'error', currentIndex: 0, statements: [] })
fakeWorkerHandlers.set('query.cancel', () => null)
fakeWorkerHandlers.set('result.page', ({ resultId, offset, limit }: { resultId: string; offset: number; limit: number }) => {
  const result = results.get(resultId) ?? { columns: [], rows: [] }
  return { rows: result.rows.slice(offset, offset + limit), totalRows: result.rows.length, filteredRows: result.rows.length }
})
fakeWorkerHandlers.set('result.cell', ({ resultId, row, col }: { resultId: string; row: number; col: number }) => ({ value: String(results.get(resultId)?.rows[row]?.[col] ?? ''), kind: 'text' }))
fakeWorkerHandlers.set('result.release', () => null)
fakeWorkerHandlers.set('table.page', ({ offset, limit }: { offset: number; limit: number }) => ({ columns: columns.map(({ name, type, nullable, isPrimaryKey }) => ({ name, type, nullable, isPrimaryKey })), rows: makeRows(Math.min(offset + limit, 120)).slice(offset, offset + limit), hasMore: offset + limit < 120 }))
fakeWorkerHandlers.set('table.count', () => ({ count: 120, exact: true }))
fakeWorkerHandlers.set('table.cell', () => ({ value: 'Mock cell value', kind: 'text' }))
fakeWorkerHandlers.set('export.start', () => ({ exportId: 'export-demo', bytes: 0, chunks: 1, rows: 120, truncated: false }))
fakeWorkerHandlers.set('export.chunk', () => ({ data: 'id,email\n1,member.001@example.test\n' }))
