import type { Driver } from './driver.ts'
import { describeError } from './pg/errors.ts'
import { introspect } from './pg/introspect.ts'
import { open } from './pg/session.ts'
import { countSql, pageSql, quoteIdent, setSchemaSql } from './pg/sql.ts'

const driver: Driver = {
  id: 'postgres',
  dialect: 'postgres',
  defaultPort: 5432,
  open,
  describeError,
  quoteIdent,
  introspect,
  pageSql,
  countSql,
  setSchemaSql,
  currentSchemaSql: 'SELECT current_schema()'
}

export default driver
