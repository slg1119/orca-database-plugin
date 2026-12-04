import type { TablePageQuery, TableQuery } from '../driver.ts'
import type { ColumnFilter } from '../../../shared/model.ts'

export function quoteIdent(name: string): string {
  return '`' + name.replaceAll('`', '``') + '`'
}

export function setSchemaSql(schema: string): string {
  return 'USE ' + quoteIdent(schema)
}

export function qualifiedName(schema: string, table: string): string {
  return quoteIdent(schema) + '.' + quoteIdent(table)
}

function contains(column: string, value: string, params: unknown[]): string {
  params.push('%' + value.replace(/[!%_]/g, char => '!' + char) + '%')
  return 'LOWER(CAST(' + quoteIdent(column) + ' AS CHAR)) LIKE LOWER(?) ESCAPE \'!\''
}

function condition(column: string, filter: ColumnFilter, params: unknown[]): string {
  const identifier = quoteIdent(column)
  switch (filter.op) {
    case 'null': return identifier + ' IS NULL'
    case 'notnull': return identifier + ' IS NOT NULL'
    case 'contains': return contains(column, filter.value, params)
    default: {
      const operators = { eq: '=', ne: '<>', gt: '>', ge: '>=', lt: '<', le: '<=' }
      params.push(filter.value)
      return identifier + ' ' + operators[filter.op] + ' ?'
    }
  }
}

function fromWhere(query: TableQuery, params: unknown[]): string {
  const conditions = query.filters.map(({ column, filter }) => condition(column, filter, params))
  const search = query.search
  if (search && query.columns.length) {
    conditions.push('(' + query.columns.map(c => contains(c.name, search, params)).join(' OR ') + ')')
  }
  if (query.where?.trim()) conditions.push('(' + query.where + ')')
  return ' FROM ' + qualifiedName(query.schema, query.table) +
    (conditions.length ? ' WHERE ' + conditions.join(' AND ') : '')
}

export function pageSql(query: TablePageQuery): { sql: string; params: unknown[] } {
  const params: unknown[] = []
  let sql = 'SELECT *' + fromWhere(query, params)
  if (query.sort.length) {
    sql += ' ORDER BY ' + query.sort.map(s => quoteIdent(s.column) + (s.dir === 'desc' ? ' DESC' : ' ASC')).join(', ')
  }
  sql += ' LIMIT ? OFFSET ?'
  params.push(query.limit, query.offset)
  return { sql, params }
}

export function countSql(query: TableQuery): { sql: string; params: unknown[] } {
  const params: unknown[] = []
  return { sql: 'SELECT COUNT(*)' + fromWhere(query, params), params }
}
