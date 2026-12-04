// The contract every database driver implements (spec §8). Driver modules are loaded lazily:
// `await import('./postgres.ts')` etc., each module's default export is a `Driver`.
import type {
  Column,
  ColumnFilter,
  CompletionSchema,
  DriverId,
  SqlDriverId,
  ObjectKind,
  ObjectList,
  RawValue,
  SchemaInfo,
  TableDetail,
  TlsMode
} from '../../shared/model.ts'

export type SqlDialect = SqlDriverId

/** Where and how to connect, after credentials and the SSH tunnel are resolved. */
export type ResolvedTarget = {
  /** Host and port to dial: the database itself, or 127.0.0.1:<local port> through an SSH tunnel. */
  host: string
  port: number
  /** The database host as configured; TLS checks the certificate against this name. */
  originalHost: string
  /** Local SQLite file path; `host`, `port` and `originalHost` are unused for SQLite. */
  filePath?: string
  database?: string
  /** Oracle only: replaces host/port/database. */
  connectString?: string
  oracleSid?: boolean
  user?: string
  password?: string
  tls: {
    mode: TlsMode
    /** PEM text read from the user's CA file, when they set one. */
    ca?: string
    /** The local CA path, used by clients that read certificates themselves. */
    caFile?: string
    /** Oracle only: folder holding `ewallet.pem`. */
    walletDir?: string
  }
  /** Ask the server for a read-only session where it supports one (spec §9.3). */
  readOnly: boolean
  connectTimeoutMs: number
  /** Metadata sessions only: per-statement timeout. */
  statementTimeoutMs?: number
  purpose: 'meta' | 'console' | 'test'
}

export type ExecOptions = {
  /** Stop reading rows past this many; `truncated` tells whether more were left. */
  maxRows: number
  /** Bound parameters, in the driver's placeholder style ($1 / ? / :1). Always passed to PG (extended protocol). */
  params?: unknown[]
}

export type ExecOutcome =
  | { kind: 'rows'; columns: Column[]; rows: RawValue[][]; truncated: boolean }
  | { kind: 'update'; affected: number }
  | { kind: 'ok' }

/** A driver failure, already sorted into the app's error codes (spec §6.4, §11). */
export type DriverErrorInfo = {
  code: 'auth_failed' | 'network' | 'tls' | 'driver' | 'cancelled'
  message: string
  /** 0-based character offset into the statement, when the server reports one. */
  position?: number
}

export interface Session {
  readonly serverVersion: string
  readonly closed: boolean
  /** Runs one statement (the caller splits scripts). */
  execute(sql: string, options: ExecOptions): Promise<ExecOutcome>
  /** Interrupts the statement this session is running, if any; resolves when the server acknowledged. */
  cancel(): Promise<void>
  close(): Promise<void>
}

export type TableRef = { schema: string; table: string }

export type TableQuery = TableRef & {
  columns: Column[]
  sort: { column: string; dir: 'asc' | 'desc' }[]
  filters: { column: string; filter: ColumnFilter }[]
  /** Text any column must contain (case-insensitive). */
  search?: string
  /** Raw WHERE fragment typed by the user, ANDed with the rest. */
  where?: string
}

export type TablePageQuery = TableQuery & { offset: number; limit: number }

export interface Introspector {
  schemas(session: Session): Promise<{ schemas: SchemaInfo[]; current: string | null }>
  objects(session: Session, schema: string): Promise<ObjectList>
  columns(session: Session, ref: TableRef): Promise<TableDetail>
  ddl(session: Session, schema: string, name: string, kind: ObjectKind): Promise<string>
  /** Tables and columns of the given schemas, at most `maxTables` tables in all. */
  completion(session: Session, schemas: string[], maxTables: number): Promise<CompletionSchema>
  /** Planner statistics row count, or null when the server has none. */
  estimatedCount(session: Session, ref: TableRef): Promise<number | null>
}

export interface Driver {
  readonly id: SqlDialect
  readonly dialect: SqlDialect
  readonly defaultPort: number
  open(target: ResolvedTarget): Promise<Session>
  /** Maps any error the driver library throws to the app's codes. */
  describeError(error: unknown): DriverErrorInfo
  quoteIdent(name: string): string
  readonly introspect: Introspector
  pageSql(query: TablePageQuery): { sql: string; params: unknown[] }
  countSql(query: TableQuery): { sql: string; params: unknown[] }
  /** A statement that makes `schema` the session's current schema (PG search_path, MySQL USE, Oracle CURRENT_SCHEMA). */
  setSchemaSql(schema: string): string
  /** A query returning one row with one column: the current schema name. */
  readonly currentSchemaSql: string
}

export type DriverModule = { default: Driver }
