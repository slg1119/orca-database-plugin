import type { Driver } from './driver.ts'
import { introspect } from './oracle/introspect.ts'
import { describeError } from './oracle/errors.ts'
import { openConnection } from './oracle/session.ts'
import { countSql, pageSql, quoteIdent, setSchemaSql } from './oracle/sql.ts'

const oracle: Driver = {
  id: 'oracle',
  dialect: 'oracle',
  defaultPort: 1521,
  open: openConnection,
  describeError,
  quoteIdent,
  introspect,
  pageSql,
  countSql,
  setSchemaSql,
  currentSchemaSql: "SELECT SYS_CONTEXT('USERENV','CURRENT_SCHEMA') FROM DUAL",
}

export {
  buildConnectionOptions, makeSession, normalizeSql, sessionSetupSql,
} from './oracle/session.ts'
export { describeError } from './oracle/errors.ts'
export { countSql, pageSql, quoteIdent, setSchemaSql } from './oracle/sql.ts'
export { columnFromMetadata, fetchTypeHandler, temporalText, toRawValue } from './oracle/values.ts'
export type { OracleConnection, OracleMetadata } from './oracle/native.ts'

export default oracle
