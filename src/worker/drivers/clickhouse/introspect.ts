import type {
  ColumnInfo,
  CompletionSchema,
  IndexInfo,
  ObjectList,
  RawValue
} from '../../../shared/model.ts'
import type { Introspector, Session, TableRef } from '../driver.ts'
import { quoteIdent } from './sql.ts'

async function catalog(session: Session, sql: string, params: unknown[] = []): Promise<RawValue[][]> {
  const result = await session.execute(sql, { params, maxRows: 1_000_000 })
  if (result.kind !== 'rows' || result.truncated) throw new Error('Incomplete ClickHouse catalog result')
  return result.rows
}

const truthy = (value: RawValue | undefined): boolean => value === true || value === 1 || value === '1'
const textOrNull = (value: RawValue | undefined): string | null => value == null ? null : String(value)

export const introspect: Introspector = {
  async schemas(session) {
    const rows = await catalog(session, 'SELECT name,currentDatabase() FROM system.databases ORDER BY name')
    return {
      schemas: rows.map(([name]) => ({
        name: String(name),
        isSystem: ['system', 'INFORMATION_SCHEMA', 'information_schema'].includes(String(name))
      })),
      current: textOrNull(rows[0]?.[1])
    }
  },

  async objects(session, schema) {
    const result: ObjectList = { tables: [], views: [], matviews: [] }
    const rows = await catalog(session,
      'SELECT name,engine,comment FROM system.tables WHERE database={p1:String} ORDER BY name', [schema])
    for (const [name, engine, comment] of rows) {
      const engineName = String(engine)
      const group = ['MaterializedView', 'WindowView'].includes(engineName)
        ? result.matviews
        : ['View', 'LiveView'].includes(engineName) ? result.views : result.tables
      group.push({ name: String(name), comment: textOrNull(comment) })
    }
    return result
  },

  async columns(session, ref: TableRef) {
    const rows = await catalog(session, [
      'SELECT name,type,position,default_kind,default_expression,is_in_primary_key,comment,is_in_sorting_key',
      'FROM system.columns WHERE database={p1:String} AND table={p2:String} ORDER BY position'
    ].join('\n'), [ref.schema, ref.table])
    const columns: ColumnInfo[] = rows.map(row => ({
      name: String(row[0]),
      type: String(row[1]),
      ordinal: Number(row[2]),
      nullable: /^Nullable\(/i.test(String(row[1])),
      isPrimaryKey: truthy(row[5]),
      default: row[3] == null || String(row[3]) === '' ? null : String(row[4]),
      comment: textOrNull(row[6])
    }))

    const sorting = columns.filter((_column, index) => truthy(rows[index]?.[7])).map(column => column.name)
    const indexes: IndexInfo[] = sorting.length
      ? [{ name: 'Sorting key', columns: sorting, unique: false, primary: true }]
      : []
    try {
      const skipping = await catalog(session, [
        'SELECT name,expr,type FROM system.data_skipping_indices',
        'WHERE database={p1:String} AND table={p2:String} ORDER BY name'
      ].join('\n'), [ref.schema, ref.table])
      for (const [name, expression, type] of skipping) {
        indexes.push({
          name: String(name) + ' (' + String(type) + ')',
          columns: [String(expression)],
          unique: false,
          primary: false
        })
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (!/unknown table|unknown identifier|doesn't exist|does not exist/i.test(message)) throw error
    }
    return { columns, indexes, foreignKeys: [] }
  },

  async ddl(session, schema, name, kind) {
    const qualified = quoteIdent(schema) + '.' + quoteIdent(name)
    if (kind === 'matview') {
      const rows = await catalog(session, 'SHOW CREATE TABLE ' + qualified)
      const ddl = rows[0]?.[1] ?? rows[0]?.[0]
      if (ddl != null) return String(ddl)
    } else {
      const rows = await catalog(session, 'SHOW CREATE TABLE ' + qualified)
      const ddl = rows[0]?.[1] ?? rows[0]?.[0]
      if (ddl != null) return String(ddl)
    }
    throw new Error('ClickHouse object not found: ' + qualified)
  },

  async completion(session: Session, schemas: string[], maxTables: number) {
    if (!schemas.length || maxTables <= 0) return {}
    const rows = await catalog(session, [
      'SELECT database,name,groupArray(column_name)',
      'FROM (',
      '  SELECT c.database AS database,c.table AS name,c.name AS column_name,c.position AS position',
      '  FROM system.columns c',
      '  WHERE c.database IN {p1:Array(String)}',
      '  ORDER BY c.database,c.table,c.position',
      ')',
      'GROUP BY database,name ORDER BY database,name LIMIT {p2:UInt64}'
    ].join('\n'), [schemas, maxTables])
    const result: CompletionSchema = {}
    for (const [schema, table, columns] of rows) {
      const tables = result[String(schema)] ??= {}
      let names: unknown = columns
      if (typeof columns === 'string') {
        try { names = JSON.parse(columns) as unknown } catch { names = [] }
      }
      tables[String(table)] = Array.isArray(names) ? names.map(String) : []
    }
    return result
  },

  async estimatedCount(session, ref) {
    const rows = await catalog(session,
      'SELECT toString(total_rows) FROM system.tables WHERE database={p1:String} AND name={p2:String}',
      [ref.schema, ref.table])
    const value = rows[0]?.[0]
    if (value == null || String(value) === '') return null
    const count = Number(value)
    return Number.isFinite(count) && count >= 0 ? count : null
  }
}
