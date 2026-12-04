import type { Driver } from './driver.ts'
import { describeError } from './sqlite/errors.ts'
import { introspect } from './sqlite/introspect.ts'
import { open } from './sqlite/session.ts'
import { countSql, CURRENT_SCHEMA_SQL, pageSql, quoteIdent, setSchemaSql } from './sqlite/sql.ts'

const driver: Driver = {
  id: 'sqlite',
  dialect: 'sqlite',
  defaultPort: 0,
  open,
  describeError,
  quoteIdent,
  introspect,
  pageSql,
  countSql,
  setSchemaSql,
  currentSchemaSql: CURRENT_SCHEMA_SQL
}

export default driver
