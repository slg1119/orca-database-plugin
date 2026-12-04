import type { TablePageQuery, TableQuery } from '../driver.ts'

export function quoteIdent(name: string): string {
  return '"' + name.replaceAll('"', '""') + '"'
}

export function setSchemaSql(schema: string): string {
  return 'SET search_path TO ' + quoteIdent(schema)
}

function containsPattern(value: string): string {
  return '%' + value.replace(/[\\%_]/g, char => '\\' + char) + '%'
}

function fromWhere(query: TableQuery): { sql: string; params: unknown[] } {
  const params: unknown[] = []
  const bind = (value: unknown) => '$' + params.push(value)
  const predicates: string[] = []
  const comparisons = { eq: '=', ne: '<>', gt: '>', ge: '>=', lt: '<', le: '<=' }

  for (const { column, filter } of query.filters) {
    const name = quoteIdent(column)
    if (filter.op === 'null') predicates.push(name + ' IS NULL')
    else if (filter.op === 'notnull') predicates.push(name + ' IS NOT NULL')
    else if (filter.op === 'contains') predicates.push(name + '::text ILIKE ' + bind(containsPattern(filter.value)))
    else if ('value' in filter) predicates.push(name + ' ' + comparisons[filter.op] + ' ' + bind(filter.value))
  }

  if (query.search) {
    if (query.columns.length) {
      const placeholder = bind(containsPattern(query.search))
      predicates.push('(' + query.columns.map(column => quoteIdent(column.name) + '::text ILIKE ' + placeholder).join(' OR ') + ')')
    } else predicates.push('FALSE')
  }

  if (query.where?.trim()) predicates.push('(' + query.where + ')')

  const sql = ' FROM ' + quoteIdent(query.schema) + '.' + quoteIdent(query.table)
    + (predicates.length ? ' WHERE ' + predicates.join(' AND ') : '')
  return { sql, params }
}

export function countSql(query: TableQuery): { sql: string; params: unknown[] } {
  const { sql, params } = fromWhere(query)
  return { sql: 'SELECT COUNT(*)' + sql, params }
}

export function pageSql(query: TablePageQuery): { sql: string; params: unknown[] } {
  const { sql, params } = fromWhere(query)
  const order = query.sort.length
    ? ' ORDER BY ' + query.sort.map(sort => quoteIdent(sort.column) + (sort.dir === 'desc' ? ' DESC' : ' ASC')).join(', ')
    : ''
  const paging = ' LIMIT $' + params.push(query.limit) + ' OFFSET $' + params.push(query.offset)
  return { sql: 'SELECT *' + sql + order + paging, params }
}
