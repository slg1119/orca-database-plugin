import type { OrcaWorkerApi } from 'orca/worker'
import type { ColumnInfo, ConnectionConfig, TableDetail } from '../../shared/model.ts'
import type { CredentialStore } from '../credentials.ts'
import type { ExportStore } from '../exports.ts'
import type { JobRunner } from '../jobs.ts'
import type { ResultStore } from '../results.ts'
import type { SessionManager } from '../sessions.ts'

export type WorkerContext = {
  orca: OrcaWorkerApi
  credentials: CredentialStore
  sessions: SessionManager
  jobs: JobRunner
  results: ResultStore
  exports: ExportStore
  tableDetails: Map<string, { expiresAt: number; value: TableDetail }>
}

export function requireConn(value: unknown): ConnectionConfig {
  if (!value || typeof value !== 'object') throw Object.assign(new Error('[invalid] Connection is required'), { code: 'action_failed' })
  const conn = value as ConnectionConfig
  if (!conn.id || !conn.name || !['postgres', 'mysql', 'oracle', 'sqlite', 'sqlserver', 'clickhouse'].includes(conn.driver)
    || (conn.driver === 'sqlite'
      ? typeof conn.file !== 'string' || !conn.file.trim()
      : !conn.host || !Number.isInteger(conn.port))) {
    throw Object.assign(new Error('[invalid] Connection settings are incomplete'), { code: 'action_failed' })
  }
  return conn
}

export function tableDetailKey(conn: ConnectionConfig, schema: string, table: string): string {
  return `${conn.id}\u0000${schema}\u0000${table}`
}

export async function tableDetail(context: WorkerContext, conn: ConnectionConfig, schema: string, table: string): Promise<TableDetail> {
  const key = tableDetailKey(conn, schema, table)
  const cached = context.tableDetails.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.value
  const value = await context.sessions.withMeta(conn, async (session, driver) => driver.introspect.columns(session, { schema, table }))
  context.tableDetails.set(key, { expiresAt: Date.now() + 60_000, value })
  return value
}

export function columnsOnly(columns: ColumnInfo[]): { name: string; type: string; nullable?: boolean; isPrimaryKey?: boolean }[] {
  return columns.map(({ name, type, nullable, isPrimaryKey }) => ({
    name,
    type,
    ...(nullable !== undefined ? { nullable } : {}),
    ...(isPrimaryKey !== undefined ? { isPrimaryKey } : {})
  }))
}
