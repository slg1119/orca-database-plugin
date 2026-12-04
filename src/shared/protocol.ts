// The frame <-> worker contract (spec §6). Both src/editor and src/worker import this file, so
// `orca.plugin.request` and `orca.panels.handle` type-check against the same names.
import type {
  Cell,
  Column,
  ColumnInfo,
  CompletionSchema,
  ConnectionConfig,
  FilterSpec,
  ForeignKeyInfo,
  IndexInfo,
  LocalOverrides,
  ObjectKind,
  ObjectList,
  SchemaInfo,
  SecretsProtection,
  SortSpec,
  TableFilter,
  // Aliased: inside `declare module 'orca'` the bare name would resolve to Orca's own TableSort.
  TableSort as DbTableSort
} from './model.ts'

// ---------------------------------------------------------------------------------------------
// Errors. Orca passes host codes (`invalid_params`, `conflict`, ...) through and turns any other
// `code` into `action_failed`, so app errors carry their code as a `[code] ` message prefix.

export type AppErrorCode =
  | 'needs_password'
  | 'auth_failed'
  | 'network'
  | 'tls'
  | 'ssh'
  | 'read_only'
  | 'confirm_required'
  | 'stale'
  | 'too_large'
  | 'driver'
  | 'cancelled'
  | 'conflict'
  | 'invalid'

const HOST_CODES = new Set(['invalid_params', 'conflict', 'timeout', 'cancelled', 'too_large', 'unavailable'])

/** An Error the worker throws from a handler; the frame reads it back with `parseAppError`. */
export function appError(code: AppErrorCode, message: string): Error & { code: string } {
  const hostCode = HOST_CODES.has(code) ? code : 'action_failed'
  return Object.assign(new Error(`[${code}] ${message}`), { code: hostCode })
}

/** `{ code, message }` from anything a `plugin.request` rejected with (or a worker threw). */
export function parseAppError(error: unknown): { code: string; message: string } {
  const raw = error instanceof Error ? error.message : String(error ?? 'Unknown error')
  const tagged = /^\[([a-z_]+)\]\s*([\s\S]*)$/.exec(raw)
  if (tagged) return { code: tagged[1]!, message: tagged[2]! }
  const code = (error as { code?: unknown } | null)?.code
  return { code: typeof code === 'string' ? code : 'action_failed', message: raw }
}

// ---------------------------------------------------------------------------------------------
// Query jobs (spec §6.3, §9.2)

export type StatementOutcome =
  | { kind: 'rows'; resultId: string; columns: Column[]; rowCount: number; truncated: boolean }
  | { kind: 'update'; affected: number }
  | { kind: 'ok' }
  | { kind: 'error'; code: string; message: string; position?: number }
  | { kind: 'skipped' }

export type StatementResult = {
  index: number
  /** First 200 characters of the statement. */
  sql: string
  /** Offsets of the statement in the SQL the job was started with. */
  range: [number, number]
  elapsedMs: number
  outcome: StatementOutcome | null
}

export type JobState = {
  jobId: string
  consoleId: string
  state: 'running' | 'done' | 'error' | 'cancelled'
  currentIndex: number
  statements: StatementResult[]
  /** Set when the console session had to be opened again (session state was reset). */
  sessionReset?: boolean
}

export type ConnState = {
  connId: string
  state: 'connecting' | 'connected' | 'idle' | 'error'
  message?: string
}

export type ExportFormat = 'csv' | 'json' | 'sql' | 'markdown'
export type ExportSource = { resultId: string } | { conn: ConnectionConfig; schema: string; table: string }

export type RedisDatabaseInfo = { index: number; keys: number; expires: number }
export type RedisKeyInfo = { key: string; type: string; ttl: number }
export type RedisKeyView = {
  type: string
  ttl: number
  length: number | null
  memoryBytes: number | null
  textValue: string | null
  jsonValue: string | null
  columns: Column[]
  rows: Cell[][]
  nextCursor: string | null
  hasMore: boolean
}
export type NoSqlGridAnswer = { columns: Column[]; rows: Cell[][]; summary: string }
export type MongoCollectionInfo = { name: string; kind: 'collection' | 'view'; count: number | null }

type Conn = { conn: ConnectionConfig }
type ValueAnswer = { value: string | null; kind: 'text' | 'hex' }
export type PanelWorkspaceAnswer = {
  workspace: { name: string } | null
  connections: ConnectionConfig[]
  error?: string
}

declare module 'orca' {
  interface PluginRequests {
    'app.ping': { output: { ok: true; version: string } }
    'workspace.noteOpened': {
      input: { workspaceId?: string; sha256: string; size: number }
      output: null
    }
    'panel.workspace': { input: Record<string, never>; output: PanelWorkspaceAnswer }
    'panel.openWorkspace': { input: Record<string, never>; output: null }

    'conn.test': { input: Conn; output: { serverVersion: string; latencyMs: number } }
    'conn.getLocal': {
      input: { connId: string }
      output: {
        local: LocalOverrides
        hasPassword: boolean
        hasSshPassword: boolean
        hasSshPassphrase: boolean
        secretsProtection: SecretsProtection
      }
    }
    'conn.saveLocal': {
      input: {
        connId: string
        local: LocalOverrides
        /** string: store; null: delete; absent: keep. */
        secrets: { password?: string | null; sshPassword?: string | null; sshPassphrase?: string | null }
      }
      output: null
    }
    'conn.setSessionPassword': { input: { connId: string; password: string; save: boolean }; output: null }
    'conn.forget': { input: { connId: string }; output: null }
    'conn.disconnect': { input: { connId: string }; output: null }

    'meta.schemas': { input: Conn; output: { schemas: SchemaInfo[]; current: string | null } }
    'meta.objects': { input: Conn & { schema: string }; output: ObjectList }
    'meta.columns': {
      input: Conn & { schema: string; table: string }
      output: { columns: ColumnInfo[]; indexes: IndexInfo[]; foreignKeys: ForeignKeyInfo[] }
    }
    'meta.ddl': { input: Conn & { schema: string; name: string; kind: ObjectKind }; output: { ddl: string } }
    'meta.completion': { input: Conn; output: { schemas: CompletionSchema } }

    'console.open': { input: Conn & { consoleId: string }; output: { currentSchema: string | null } }
    'console.setSchema': {
      input: Conn & { consoleId: string; schema: string }
      output: { currentSchema: string | null }
    }
    'console.close': { input: { consoleId: string }; output: null }

    'query.start': {
      input: Conn & { consoleId: string; sql: string; maxRows: number; confirmed: boolean }
      output: { jobId: string }
    }
    'query.status': { input: { jobId: string }; output: JobState }
    'query.cancel': { input: { jobId: string }; output: null }

    'result.page': {
      input: { resultId: string; offset: number; limit: number; sort?: SortSpec; filter?: FilterSpec }
      output: { rows: Cell[][]; totalRows: number; filteredRows: number }
    }
    'result.cell': {
      input: { resultId: string; row: number; col: number; sort?: SortSpec; filter?: FilterSpec }
      output: ValueAnswer
    }
    'result.release': { input: { resultId: string }; output: null }

    'table.page': {
      input: Conn & { schema: string; table: string; offset: number; limit: number; sort?: DbTableSort; filter?: TableFilter }
      output: { columns: Column[]; rows: Cell[][]; hasMore: boolean }
    }
    'table.count': {
      input: Conn & { schema: string; table: string; filter?: TableFilter }
      output: { count: number; exact: boolean }
    }
    'table.cell': {
      input: Conn & {
        schema: string
        table: string
        /** Primary-key column -> value of the row, or `{ offset }` with the tab's sort and filter. */
        key: { pk: Record<string, string | number | null> } | { offset: number; sort?: DbTableSort; filter?: TableFilter }
        column: string
      }
      output: ValueAnswer
    }

    'redis.test': { input: Conn; output: { serverVersion: string; latencyMs: number } }
    'redis.databases': { input: Conn; output: { databases: RedisDatabaseInfo[] } }
    'redis.keys': {
      input: Conn & { databaseIndex: number; pattern?: string; cursor?: string; count?: number }
      output: { keys: RedisKeyInfo[]; nextCursor: string | null }
    }
    'redis.key': {
      input: Conn & { databaseIndex: number; key: string; cursor?: string; offset?: number; count?: number }
      output: RedisKeyView
    }
    'redis.command': { input: Conn & { command: string; confirmed: boolean }; output: NoSqlGridAnswer }

    'mongo.test': { input: Conn; output: { serverVersion: string; latencyMs: number } }
    'mongo.databases': { input: Conn; output: { databases: string[] } }
    'mongo.collections': {
      input: Conn & { database: string }
      output: { collections: MongoCollectionInfo[] }
    }
    'mongo.indexes': {
      input: Conn & { database: string; collection: string }
      output: { indexes: Record<string, unknown>[] }
    }
    'mongo.collection.page': {
      input: Conn & { database: string; collection: string; filter?: string; sort?: string; projection?: string; columns?: Column[]; offset: number; limit: number }
      output: { columns: Column[]; rows: Cell[][]; count: number }
    }
    'mongo.collection.document': {
      input: Conn & { database: string; collection: string; filter?: string; sort?: string; projection?: string; offset: number }
      output: { document: string | null }
    }
    'mongo.console': {
      input: Conn & { statement: string; database?: string; confirmed: boolean }
      output: NoSqlGridAnswer
    }
    'mongo.export.start': {
      input: Conn & { database: string; collection: string; filter?: string; sort?: string; projection?: string; format: 'json' | 'csv' }
      output: { exportId: string; bytes: number; chunks: number; rows: number; truncated: boolean }
    }

    'export.start': {
      input: {
        source: ExportSource
        sort?: SortSpec | DbTableSort
        filter?: FilterSpec | TableFilter
        format: ExportFormat
        tableName?: string
      }
      output: { exportId: string; bytes: number; chunks: number; rows: number; truncated: boolean }
    }
    'export.chunk': { input: { exportId: string; index: number }; output: { data: string } }
  }

  interface PluginPanelEvents {
    'query.update': JobState
    'conn.state': ConnState
    'panel.workspaceChanged': { name: string }
  }
}

/** Limits from Orca's bridge (spec §2) and this plugin's own budgets (spec §9.6). */
export const LIMITS = {
  requestInputBytes: 64 * 1024,
  answerBudgetBytes: 900 * 1024,
  pageRows: 200,
  truncateTextChars: 1000,
  binaryPreviewBytes: 64,
  defaultMaxRows: 500,
  maxRowsChoices: [100, 500, 1000, 5000] as const,
  fetchAllRows: 100_000,
  exportMaxRows: 100_000,
  exportMaxBytes: 64 * 1024 * 1024,
  completionMaxTables: 5000,
  historyEntries: 200,
  scriptMaxResults: 10
} as const
