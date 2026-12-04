// Data shapes shared by the editor frame and the worker. Pure types: no DOM, no Node.
// Spec: docs/superpowers/specs/2026-12-04-db-explorer-design.md §5, §6.1

export type DriverId = 'postgres' | 'mysql' | 'oracle' | 'sqlite' | 'sqlserver' | 'clickhouse' | 'redis' | 'mongodb'
export type SqlDriverId = Exclude<DriverId, 'redis' | 'mongodb'>
export type TlsMode = 'disable' | 'require' | 'verify-ca' | 'verify-full'
export type ConnectionColor = 'red' | 'orange' | 'yellow' | 'green' | 'blue' | 'purple'

export const DEFAULT_PORTS: Partial<Record<DriverId, number>> = { postgres: 5432, mysql: 3306, oracle: 1521, sqlserver: 1433, clickhouse: 8123, redis: 6379, mongodb: 27017 }

/** One connection as stored in the shared `.orcadb` file. Never holds a user name or password. */
export type ConnectionConfig = {
  id: string
  name: string
  driver: DriverId
  /** Network databases only. SQLite uses `file` instead. */
  host?: string
  /** Network databases only. SQLite uses `file` instead. */
  port?: number
  /** SQLite database file path, or `:memory:` for a scratch database. */
  file?: string
  /** SQL database name or MongoDB default database. */
  database?: string
  /** Oracle connect string. MongoDB uses `mongodb.connectionString`. */
  connectString?: string
  oracle?: { sid?: boolean }
  color?: ConnectionColor | null
  readOnly?: boolean
  tls?: { mode: TlsMode }
  ssh?: { host: string; port: number }
  /** Schemas shown in the tree; absent: every non-system schema. */
  schemas?: string[]
  /** Redis logical database selected by default. The explorer can also browse other populated databases. */
  redis?: { databaseIndex?: number }
  /** MongoDB settings. Credentials are kept in local settings and secrets, never here. */
  mongodb?: { connectionString?: string; authSource?: string }
  /** Unknown keys are kept on round trip. */
  [extra: string]: unknown
}

export type SshAuth = 'agent' | 'key' | 'password'

/** Per-user values kept in plugin storage under `conn:<id>:local`. */
export type LocalOverrides = {
  user?: string
  tls?: { caFile?: string | null; walletDir?: string | null }
  ssh?: { user?: string; auth?: SshAuth; keyFile?: string | null }
}

export type Column = {
  name: string
  /** Database type name as the server spells it, e.g. `int8`, `varchar(255)`, `NUMBER(10,2)`. */
  type: string
  nullable?: boolean
  isPrimaryKey?: boolean
}

/** A value as a driver returns it: text never cut, binary as bytes, numbers that lose precision as strings. */
export type RawValue = null | string | number | boolean | Uint8Array

/** A value as it crosses to the frame (JSON). Long text and binary are cut; `result.cell` gives the whole value. */
export type Cell =
  | null
  | string
  | number
  | boolean
  | { t: 'trunc'; text: string; length: number }
  | { t: 'bin'; size: number; hex: string }

/** One column's filter box, parsed (spec §10.2): `=x`, `!=x`, `>x`, `>=x`, `<x`, `<=x`, `null`, `!null`, else contains. */
export type ColumnFilter =
  | { op: 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le' | 'contains'; value: string }
  | { op: 'null' | 'notnull' }

/** Sort and filter of a buffered (console) result: columns by index. */
export type SortSpec = { column: number; dir: 'asc' | 'desc' }[]
export type FilterSpec = { columns?: Record<string, string>; search?: string }

/** Sort and filter of a table tab (server side): columns by name, plus a raw WHERE fragment. */
export type TableSort = { column: string; dir: 'asc' | 'desc' }[]
export type TableFilter = { columns?: Record<string, string>; search?: string; where?: string }

export type SchemaInfo = { name: string; isSystem: boolean }
export type NamedObject = { name: string; comment?: string | null }
export type ObjectList = { tables: NamedObject[]; views: NamedObject[]; matviews: NamedObject[] }
export type ObjectKind = 'table' | 'view' | 'matview'

export type ColumnInfo = Column & {
  ordinal: number
  default?: string | null
  comment?: string | null
}
export type IndexInfo = { name: string; columns: string[]; unique: boolean; primary: boolean }
export type ForeignKeyInfo = {
  name: string
  columns: string[]
  refSchema: string
  refTable: string
  refColumns: string[]
}
export type TableDetail = { columns: ColumnInfo[]; indexes: IndexInfo[]; foreignKeys: ForeignKeyInfo[] }

/** `schema -> table -> column names`, for SQL completion. */
export type CompletionSchema = Record<string, Record<string, string[]>>

export type SecretsProtection = 'os-keyring' | 'unavailable'
