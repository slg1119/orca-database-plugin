import type { Driver } from './driver.ts'
import { describeError } from './sqlserver/errors.ts'
import { introspect } from './sqlserver/introspect.ts'
import { open } from './sqlserver/session.ts'
import { countSql, pageSql, quoteIdent, setSchemaSql } from './sqlserver/sql.ts'

const driver: Driver = {
  id: 'sqlserver',
  dialect: 'sqlserver',
  defaultPort: 1433,
  open,
  describeError,
  quoteIdent,
  introspect,
  pageSql,
  countSql,
  setSchemaSql,
  currentSchemaSql: "SELECT COALESCE(CONVERT(nvarchar(128),SESSION_CONTEXT(N'dbx_schema')),SCHEMA_NAME())"
}

export default driver
