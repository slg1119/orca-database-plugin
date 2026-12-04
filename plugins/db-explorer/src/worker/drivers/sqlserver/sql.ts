import type { TablePageQuery, TableQuery } from '../driver.ts'

export function quoteIdent(name: string): string {
  return '[' + name.replaceAll(']', ']]') + ']'
}

export function setSchemaSql(schema: string): string {
  const value = schema.replaceAll("'", "''")
  return "EXEC sys.sp_set_session_context @key=N'dbx_schema', @value=N'" + value + "'"
}

function containsPattern(value: string): string {
  return '%' + value.replaceAll('!', '!!').replaceAll('%', '!%').replaceAll('_', '!_').replaceAll('[', '![') + '%'
}

function fromWhere(query: TableQuery): { sql: string; params: unknown[] } {
  const params: unknown[] = []
  const bind = (value: unknown) => '@p' + params.push(value)
  const predicates: string[] = []
  const comparisons = { eq: '=', ne: '<>', gt: '>', ge: '>=', lt: '<', le: '<=' }

  for (const { column, filter } of query.filters) {
    const name = quoteIdent(column)
    if (filter.op === 'null') predicates.push(name + ' IS NULL')
    else if (filter.op === 'notnull') predicates.push(name + ' IS NOT NULL')
    else if (filter.op === 'contains') {
      predicates.push('UPPER(CONVERT(nvarchar(max), ' + name + ')) LIKE UPPER(' + bind(containsPattern(filter.value)) + ") ESCAPE '!'")
    } else if ('value' in filter) {
      predicates.push(name + ' ' + comparisons[filter.op] + ' ' + bind(filter.value))
    }
  }

  if (query.search) {
    if (query.columns.length) {
      const placeholder = bind(containsPattern(query.search))
      predicates.push('(' + query.columns.map(column =>
        'UPPER(CONVERT(nvarchar(max), ' + quoteIdent(column.name) + ')) LIKE UPPER(' + placeholder + ") ESCAPE '!'"
      ).join(' OR ') + ')')
    } else predicates.push('1=0')
  }

  if (query.where?.trim()) predicates.push('(' + query.where + ')')

  const sql = ' FROM ' + quoteIdent(query.schema) + '.' + quoteIdent(query.table)
    + (predicates.length ? ' WHERE ' + predicates.join(' AND ') : '')
  return { sql, params }
}

export function countSql(query: TableQuery): { sql: string; params: unknown[] } {
  const { sql, params } = fromWhere(query)
  return { sql: 'SELECT COUNT_BIG(*)' + sql, params }
}

export function pageSql(query: TablePageQuery): { sql: string; params: unknown[] } {
  const { sql, params } = fromWhere(query)
  const order = query.sort.length
    ? query.sort.map(sort => quoteIdent(sort.column) + (sort.dir === 'desc' ? ' DESC' : ' ASC')).join(', ')
    : '(SELECT 0)'
  const offset = '@p' + params.push(query.offset)
  const limit = '@p' + params.push(query.limit)
  return { sql: 'SELECT *' + sql + ' ORDER BY ' + order + ' OFFSET ' + offset + ' ROWS FETCH NEXT ' + limit + ' ROWS ONLY', params }
}
