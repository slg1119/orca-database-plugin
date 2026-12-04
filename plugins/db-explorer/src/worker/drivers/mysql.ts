import type { Driver } from './driver.ts'
import { open } from './mysql/session.ts'
import { describeError } from './mysql/errors.ts'
import { introspect } from './mysql/introspect.ts'
import { countSql, pageSql, quoteIdent, setSchemaSql } from './mysql/sql.ts'

const driver: Driver = {
  id: 'mysql',
  dialect: 'mysql',
  defaultPort: 3306,
  open,
  describeError,
  quoteIdent,
  introspect,
  pageSql,
  countSql,
  setSchemaSql,
  currentSchemaSql: 'SELECT DATABASE()'
}

export default driver
