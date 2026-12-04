import type { Introspector, Session } from '../driver.ts'
import type { ForeignKeyInfo, IndexInfo, ObjectList, RawValue } from '../../../shared/model.ts'
import { qualifiedName } from './sql.ts'

const SYSTEM_SCHEMAS = new Set(['mysql', 'sys', 'performance_schema', 'information_schema'])

async function queryRows(session: Session, sql: string, params: unknown[] = []): Promise<RawValue[][]> {
  const result = await session.execute(sql, { maxRows: Number.MAX_SAFE_INTEGER, params })
  if (result.kind !== 'rows' || result.truncated) throw new Error('Incomplete MySQL catalog result')
  return result.rows
}

function textOrNull(value: RawValue | undefined): string | null {
  return value == null ? null : String(value)
}

export const introspect: Introspector = {
  async schemas(session) {
    const rows = await queryRows(session, 'SELECT SCHEMA_NAME FROM information_schema.SCHEMATA ORDER BY SCHEMA_NAME')
    const current = await queryRows(session, 'SELECT DATABASE()')
    return {
      schemas: rows.map(row => ({ name: String(row[0]), isSystem: SYSTEM_SCHEMAS.has(String(row[0])) })),
      current: textOrNull(current[0]?.[0])
    }
  },

  async objects(session, schema) {
    const rows = await queryRows(session, `SELECT TABLE_NAME, TABLE_TYPE, TABLE_COMMENT
      FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME`, [schema])
    const result: ObjectList = { tables: [], views: [], matviews: [] }
    for (const [name, type, comment] of rows) {
      const object = { name: String(name), comment: textOrNull(comment) }
      if (type === 'VIEW' || type === 'SYSTEM VIEW') result.views.push(object)
      else if (type === 'BASE TABLE' || type === 'SYSTEM TABLE') result.tables.push(object)
    }
    return result
  },

  async columns(session, ref) {
    const params = [ref.schema, ref.table]
    const columns = await queryRows(session, `SELECT COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE,
      ORDINAL_POSITION, COLUMN_DEFAULT, COLUMN_COMMENT
      FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
      ORDER BY ORDINAL_POSITION`, params)
    const indexRows = await queryRows(session, `SELECT INDEX_NAME, NON_UNIQUE, COLUMN_NAME
      FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
      ORDER BY INDEX_NAME, SEQ_IN_INDEX`, params)
    const indexes = new Map<string, IndexInfo>()
    for (const [name, nonUnique, column] of indexRows) {
      const key = String(name)
      let index = indexes.get(key)
      if (!index) {
        index = { name: key, columns: [], unique: Number(nonUnique) === 0, primary: key === 'PRIMARY' }
        indexes.set(key, index)
      }
      // Functional key parts have no ordinary column name.
      if (column != null) index.columns.push(String(column))
    }
    const primary = new Set(indexes.get('PRIMARY')?.columns)
    const foreignRows = await queryRows(session, `SELECT CONSTRAINT_NAME, COLUMN_NAME,
      REFERENCED_TABLE_SCHEMA, REFERENCED_TABLE_NAME, REFERENCED_COLUMN_NAME
      FROM information_schema.KEY_COLUMN_USAGE
      WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? AND REFERENCED_TABLE_NAME IS NOT NULL
      ORDER BY CONSTRAINT_NAME, ORDINAL_POSITION`, params)
    const foreignKeys = new Map<string, ForeignKeyInfo>()
    for (const [name, column, refSchema, refTable, refColumn] of foreignRows) {
      const key = String(name)
      let foreignKey = foreignKeys.get(key)
      if (!foreignKey) {
        foreignKey = {
          name: key,
          columns: [],
          refSchema: String(refSchema),
          refTable: String(refTable),
          refColumns: []
        }
        foreignKeys.set(key, foreignKey)
      }
      foreignKey.columns.push(String(column))
      foreignKey.refColumns.push(String(refColumn))
    }
    return {
      columns: columns.map(([name, type, nullable, ordinal, defaultValue, comment]) => ({
        name: String(name),
        type: String(type),
        nullable: nullable === 'YES',
        isPrimaryKey: primary.has(String(name)),
        ordinal: Number(ordinal),
        default: textOrNull(defaultValue),
        comment: textOrNull(comment)
      })),
      indexes: [...indexes.values()],
      foreignKeys: [...foreignKeys.values()]
    }
  },

  async ddl(session, schema, name, kind) {
    if (kind === 'matview') throw new Error('MySQL does not support materialized views')
    const create = kind === 'view' ? 'VIEW ' : 'TABLE '
    const rows = await queryRows(session, 'SHOW CREATE ' + create + qualifiedName(schema, name))
    const ddl = rows[0]?.[1]
    if (typeof ddl !== 'string') throw new Error('MySQL did not return a CREATE statement')
    return ddl
  },

  async completion(session, schemas, maxTables) {
    if (!schemas.length || maxTables <= 0) return {}
    const placeholders = schemas.map(() => '?').join(', ')
    // Limit tables, not joined column rows; otherwise the final table would be incomplete.
    const rows = await queryRows(session, `SELECT t.TABLE_SCHEMA, t.TABLE_NAME, c.COLUMN_NAME
      FROM (SELECT TABLE_SCHEMA, TABLE_NAME FROM information_schema.TABLES
        WHERE TABLE_SCHEMA IN (${placeholders}) ORDER BY TABLE_SCHEMA, TABLE_NAME LIMIT ?) t
      JOIN information_schema.COLUMNS c
        ON c.TABLE_SCHEMA = t.TABLE_SCHEMA AND c.TABLE_NAME = t.TABLE_NAME
      ORDER BY t.TABLE_SCHEMA, t.TABLE_NAME, c.ORDINAL_POSITION`, [...schemas, maxTables])
    const result = new Map<string, Map<string, string[]>>()
    for (const [schema, table, column] of rows) {
      const schemaName = String(schema)
      const tableName = String(table)
      let tables = result.get(schemaName)
      if (!tables) {
        tables = new Map()
        result.set(schemaName, tables)
      }
      let names = tables.get(tableName)
      if (!names) {
        names = []
        tables.set(tableName, names)
      }
      names.push(String(column))
    }
    return Object.fromEntries([...result].map(([name, tables]) => [name, Object.fromEntries(tables)]))
  },

  async estimatedCount(session, ref) {
    const rows = await queryRows(session, 'SELECT TABLE_ROWS FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?', [ref.schema, ref.table])
    const value = rows[0]?.[0]
    return value == null ? null : Number(value)
  }
}
