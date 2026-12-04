import type {
  ColumnInfo,
  CompletionSchema,
  ForeignKeyInfo,
  IndexInfo,
  ObjectKind,
  ObjectList,
  SchemaInfo
} from '../../../shared/model.ts'
import type { Introspector, Session, TableRef } from '../driver.ts'
import { quoteIdent } from './sql.ts'

async function rows(session: Session, sql: string, params: unknown[] = []): Promise<unknown[][]> {
  const outcome = await session.execute(sql, { maxRows: 100_000, params })
  return outcome.kind === 'rows' ? outcome.rows : []
}

function str(value: unknown): string {
  return value === null || value === undefined ? '' : String(value)
}

function number(value: unknown): number {
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

async function allObjects(session: Session, schema: string): Promise<ObjectList> {
  const result = await rows(session,
    `SELECT type, name FROM ${quoteIdent(schema)}.sqlite_master WHERE type IN ('table', 'view') AND name NOT LIKE 'sqlite_%' ORDER BY type, name`)
  const objects = result.map(row => ({ type: str(row[0]), name: str(row[1]) }))
  return {
    tables: objects.filter(object => object.type === 'table').map(({ name }) => ({ name })),
    views: objects.filter(object => object.type === 'view').map(({ name }) => ({ name })),
    matviews: []
  }
}

async function columnInfo(session: Session, ref: TableRef): Promise<ColumnInfo[]> {
  const result = await rows(session, `PRAGMA ${quoteIdent(ref.schema)}.table_info(${quoteIdent(ref.table)})`)
  return result.map(row => ({
    name: str(row[1]),
    type: str(row[2]) || 'unknown',
    nullable: number(row[3]) === 0 && number(row[5]) === 0,
    isPrimaryKey: number(row[5]) > 0,
    ordinal: number(row[0]) + 1,
    default: row[4] === null ? null : str(row[4])
  }))
}

async function indexDetails(session: Session, ref: TableRef): Promise<IndexInfo[]> {
  const indexRows = await rows(session, `PRAGMA ${quoteIdent(ref.schema)}.index_list(${quoteIdent(ref.table)})`)
  const indexes: IndexInfo[] = []
  for (const row of indexRows) {
    const name = str(row[1])
    const info = await rows(session, `PRAGMA ${quoteIdent(ref.schema)}.index_info(${quoteIdent(name)})`)
    indexes.push({
      name,
      columns: info.map(item => str(item[2])).filter(Boolean),
      unique: number(row[2]) !== 0,
      primary: str(row[3]) === 'pk'
    })
  }
  return indexes
}

async function foreignKeys(session: Session, ref: TableRef): Promise<ForeignKeyInfo[]> {
  const result = await rows(session, `PRAGMA ${quoteIdent(ref.schema)}.foreign_key_list(${quoteIdent(ref.table)})`)
  const groups = new Map<number, { table: string; columns: Array<[number, string]>; refColumns: Array<[number, string]> }>()
  for (const row of result) {
    const id = number(row[0])
    const group = groups.get(id) ?? { table: str(row[2]), columns: [], refColumns: [] }
    group.columns.push([number(row[1]), str(row[3])])
    group.refColumns.push([number(row[1]), str(row[4])])
    groups.set(id, group)
  }
  return [...groups.entries()].map(([id, group]) => ({
    name: `fk_${id}`,
    columns: group.columns.sort((a, b) => a[0] - b[0]).map(([, name]) => name),
    refSchema: ref.schema,
    refTable: group.table,
    refColumns: group.refColumns.sort((a, b) => a[0] - b[0]).map(([, name]) => name)
  }))
}

export const introspect: Introspector = {
  async schemas(session): Promise<{ schemas: SchemaInfo[]; current: string | null }> {
    const result = await rows(session, 'PRAGMA database_list')
    const schemas = result.map(row => ({ name: str(row[1]), isSystem: str(row[1]) === 'temp' }))
    return { schemas, current: 'main' }
  },
  objects: allObjects,
  async columns(session, ref) {
    const [columns, indexes, keys] = await Promise.all([
      columnInfo(session, ref),
      indexDetails(session, ref),
      foreignKeys(session, ref)
    ])
    return { columns, indexes, foreignKeys: keys }
  },
  async ddl(session, schema, name, kind: ObjectKind): Promise<string> {
    if (kind === 'matview') return ''
    const type = kind === 'view' ? 'view' : 'table'
    const result = await rows(session,
      `SELECT sql FROM ${quoteIdent(schema)}.sqlite_master WHERE type = ? AND name = ?`, [type, name])
    return result[0]?.[0] == null ? '' : str(result[0][0])
  },
  async completion(session, schemas, maxTables): Promise<CompletionSchema> {
    const completion: CompletionSchema = Object.create(null)
    let count = 0
    for (const schema of schemas) {
      const objects = await allObjects(session, schema)
      for (const { name } of [...objects.tables, ...objects.views]) {
        if (count >= maxTables) return completion
        const columns = await columnInfo(session, { schema, table: name })
        completion[schema] ??= Object.create(null)
        completion[schema]![name] = columns.map(column => column.name)
        count++
      }
    }
    return completion
  },
  async estimatedCount() {
    return null
  }
}
