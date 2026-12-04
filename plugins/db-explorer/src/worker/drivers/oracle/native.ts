import { createRequire } from 'node:module'

export type OracleType = { columnTypeName: string }

export type OracleMetadata = {
  name: string
  dbType: OracleType
  dbTypeName?: string
  nullable?: boolean
  precision?: number
  scale?: number
  fetchType?: OracleType
  converter?: (value: unknown) => unknown
}

export type OracleResultSet = {
  metaData: OracleMetadata[]
  getRows(count: number): Promise<unknown[][]>
  close(): Promise<void>
}

export type OracleExecuteResult = {
  resultSet?: OracleResultSet
  rowsAffected?: number
  statementType?: string
}

export type OracleConnection = {
  oracleServerVersionString: string
  callTimeout: number
  execute(sql: string, binds?: unknown[] | Record<string, unknown>, options?: Record<string, unknown>): Promise<OracleExecuteResult>
  breakExecution(): Promise<void>
  close(): Promise<void>
}

export type OracleDb = {
  OUT_FORMAT_ARRAY: number
  DB_TYPE_NUMBER: OracleType
  DB_TYPE_DATE: OracleType
  DB_TYPE_TIMESTAMP: OracleType
  DB_TYPE_CLOB: OracleType
  DB_TYPE_NCLOB: OracleType
  DB_TYPE_BLOB: OracleType
  DB_TYPE_JSON: OracleType
  DB_TYPE_VARCHAR: OracleType
  DB_TYPE_LONG: OracleType
  DB_TYPE_LONG_NVARCHAR: OracleType
  DB_TYPE_LONG_RAW: OracleType
  getConnection(options: Record<string, unknown>): Promise<OracleConnection>
}

export const oracledb = createRequire(import.meta.url)('oracledb') as OracleDb
