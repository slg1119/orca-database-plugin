import type { Driver } from './driver.ts'
import { describeError } from './clickhouse/errors.ts'
import { introspect } from './clickhouse/introspect.ts'
import { open } from './clickhouse/session.ts'
import { countSql, pageSql, quoteIdent, setSchemaSql } from './clickhouse/sql.ts'

const driver: Driver = {
  id: 'clickhouse',
  dialect: 'clickhouse',
  defaultPort: 8123,
  open,
  describeError,
  quoteIdent,
  introspect,
  pageSql,
  countSql,
  setSchemaSql,
  currentSchemaSql: 'SELECT currentDatabase()'
}

export default driver
