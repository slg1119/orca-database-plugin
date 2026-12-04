import type { ColumnFilter } from '../../../shared/model.ts'
import type { TablePageQuery, TableQuery } from '../driver.ts'

export function quoteIdent(name: string): string {
  return `"${name.replaceAll('"', '""')}"`
}

function tableRef(query: TableQuery): string {
  return `${quoteIdent(query.schema)}.${quoteIdent(query.table)}`
}

function escapeLike(value: string): string {
  return value.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')
}

function filterSql(filter: ColumnFilter, column: string, params: unknown[]): string {
  if (filter.op === 'null') return `${column} IS NULL`
  if (filter.op === 'notnull') return `${column} IS NOT NULL`
  const operators = { eq: '=', ne: '<>', gt: '>', ge: '>=', lt: '<', le: '<=' } as const
  if (filter.op === 'contains') {
    params.push(`%${escapeLike(filter.value)}%`)
    return `LOWER(CAST(${column} AS TEXT)) LIKE LOWER(?) ESCAPE '\\'`
  }
  if (filter.op === 'eq' || filter.op === 'ne' || filter.op === 'gt' || filter.op === 'ge' || filter.op === 'lt' || filter.op === 'le') {
    params.push(filter.value)
    return `${column} ${operators[filter.op]} ?`
  }
  return `${column} IS NULL`
}

function predicate(query: TableQuery): { sql: string; params: unknown[] } {
  const params: unknown[] = []
  const conditions = query.filters.map(({ column, filter }) => filterSql(filter, quoteIdent(column), params))
  if (query.search) {
    if (query.columns.length === 0) conditions.push('FALSE')
    else {
      const search = query.columns.map(column => {
        params.push(`%${escapeLike(query.search!)}%`)
        return `LOWER(CAST(${quoteIdent(column.name)} AS TEXT)) LIKE LOWER(?) ESCAPE '\\'`
      })
      conditions.push(`(${search.join(' OR ')})`)
    }
  }
  if (query.where) conditions.push(`(${query.where})`)
  return { sql: conditions.length ? ` WHERE ${conditions.join(' AND ')}` : '', params }
}

export function pageSql(query: TablePageQuery): { sql: string; params: unknown[] } {
  const where = predicate(query)
  const order = query.sort.length
    ? ` ORDER BY ${query.sort.map(item => `${quoteIdent(item.column)} ${item.dir.toUpperCase()}`).join(', ')}`
    : ''
  return {
    sql: `SELECT * FROM ${tableRef(query)}${where.sql}${order} LIMIT ? OFFSET ?`,
    params: [...where.params, query.limit, query.offset]
  }
}

export function countSql(query: TableQuery): { sql: string; params: unknown[] } {
  const where = predicate(query)
  return { sql: `SELECT COUNT(*) FROM ${tableRef(query)}${where.sql}`, params: where.params }
}

export const CURRENT_SCHEMA_SQL = '/* dbx:current-schema */'
const SET_SCHEMA_PREFIX = '-- dbx:set-schema '

export function setSchemaSql(schema: string): string {
  return SET_SCHEMA_PREFIX + encodeURIComponent(schema)
}

export function requestedSchema(sql: string): string | undefined {
  if (!sql.startsWith(SET_SCHEMA_PREFIX)) return undefined
  try { return decodeURIComponent(sql.slice(SET_SCHEMA_PREFIX.length)) } catch { return undefined }
}
