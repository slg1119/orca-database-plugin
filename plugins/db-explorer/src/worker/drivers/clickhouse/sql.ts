import type { TablePageQuery, TableQuery } from '../driver.ts'

export function quoteIdent(name: string): string {
  return String.fromCharCode(96) + name.replaceAll(String.fromCharCode(96), String.fromCharCode(96, 96)) + String.fromCharCode(96)
}

export function setSchemaSql(schema: string): string {
  return 'USE ' + quoteIdent(schema)
}

function normalizedType(type: string): string {
  let result = type.trim()
  while (/^(?:Nullable|LowCardinality)\(/i.test(result)) {
    result = result.slice(result.indexOf('(') + 1, -1).trim()
  }
  return result
}

export function parameterType(type: string): string {
  const normalized = normalizedType(type)
  if (/^(?:U?Int(?:8|16|32|64|128|256)|Float(?:32|64)|Bool)$/i.test(normalized)) return normalized
  if (/^Decimal(?:32|64|128|256)?\(/i.test(normalized)) return normalized
  if (/^(?:Date|Date32|DateTime|DateTime64)(?:\(|$)/i.test(normalized)) return normalized
  if (/^(?:UUID|IPv4|IPv6|Enum8|Enum16|FixedString|String)/i.test(normalized)) return normalized
  return 'String'
}

function bind(params: unknown[], value: unknown, type = 'String'): string {
  params.push(value)
  return '{p' + params.length + ':' + type + '}'
}

function containsPattern(value: string): string {
  return value
}

function fromWhere(query: TableQuery): { sql: string; params: unknown[] } {
  const params: unknown[] = []
  const predicates: string[] = []
  const columns = new Map(query.columns.map(column => [column.name, column]))
  const comparisons = { eq: '=', ne: '!=', gt: '>', ge: '>=', lt: '<', le: '<=' }

  for (const { column, filter } of query.filters) {
    const name = quoteIdent(column)
    const type = parameterType(columns.get(column)?.type ?? 'String')
    if (filter.op === 'null') predicates.push(name + ' IS NULL')
    else if (filter.op === 'notnull') predicates.push(name + ' IS NOT NULL')
    else if (filter.op === 'contains') {
      predicates.push('positionCaseInsensitive(toString(' + name + '), ' + bind(params, containsPattern(filter.value)) + ') > 0')
    } else if ('value' in filter) {
      predicates.push(name + ' ' + comparisons[filter.op] + ' ' + bind(params, filter.value, type))
    }
  }

  if (query.search) {
    if (query.columns.length) {
      const parameter = bind(params, containsPattern(query.search))
      predicates.push('(' + query.columns.map(column =>
        'positionCaseInsensitive(toString(' + quoteIdent(column.name) + '), ' + parameter + ') > 0'
      ).join(' OR ') + ')')
    } else predicates.push('0')
  }
  if (query.where?.trim()) predicates.push('(' + query.where + ')')

  const sql = ' FROM ' + quoteIdent(query.schema) + '.' + quoteIdent(query.table)
    + (predicates.length ? ' WHERE ' + predicates.join(' AND ') : '')
  return { sql, params }
}

export function countSql(query: TableQuery): { sql: string; params: unknown[] } {
  const { sql, params } = fromWhere(query)
  return { sql: 'SELECT count()' + sql, params }
}

export function pageSql(query: TablePageQuery): { sql: string; params: unknown[] } {
  const { sql, params } = fromWhere(query)
  const order = query.sort.length
    ? ' ORDER BY ' + query.sort.map(sort => quoteIdent(sort.column) + (sort.dir === 'desc' ? ' DESC' : ' ASC')).join(', ')
    : ' ORDER BY tuple()'
  const limit = bind(params, query.limit, 'UInt64')
  const offset = bind(params, query.offset, 'UInt64')
  return { sql: 'SELECT *' + sql + order + ' LIMIT ' + limit + ' OFFSET ' + offset, params }
}
