import type { Column } from '../../../shared/model.ts'
import type { TablePageQuery, TableQuery } from '../driver.ts'

const dateFormat = 'YYYY-MM-DD HH24:MI:SS'
const timestampFormat = dateFormat + '.FF9'
const timestampTzFormat = timestampFormat + ' TZH:TZM'
const tableAlias = 't'
const comparisons = { eq: '=', ne: '<>', gt: '>', ge: '>=', lt: '<', le: '<=' }

function columnRef(name: string): string {
  return tableAlias + '.' + quoteIdent(name)
}

function temporalFormat(type: string): string | undefined {
  const normalized = type.toUpperCase()
  if (normalized.startsWith('DATE')) return dateFormat
  if (!normalized.startsWith('TIMESTAMP')) return undefined
  if (normalized.includes('WITH TIME ZONE') && !normalized.includes('WITH LOCAL TIME ZONE')) return timestampTzFormat
  return timestampFormat
}

function temporalBind(value: string, type: string): string {
  const normalized = type.toUpperCase()
  if (normalized.startsWith('DATE')) return "TO_DATE(" + value + ", '" + dateFormat + "')"
  if (normalized.startsWith('TIMESTAMP') && normalized.includes('WITH TIME ZONE') && !normalized.includes('WITH LOCAL TIME ZONE')) {
    return "TO_TIMESTAMP_TZ(" + value + ", '" + timestampTzFormat + "')"
  }
  if (normalized.startsWith('TIMESTAMP')) return "TO_TIMESTAMP(" + value + ", '" + timestampFormat + "')"
  return value
}

export function quoteIdent(name: string): string {
  return '"' + name.replaceAll('"', '""') + '"'
}

export function setSchemaSql(schema: string): string {
  return 'ALTER SESSION SET CURRENT_SCHEMA = ' + quoteIdent(schema)
}

function fromWhere(query: TableQuery): { sql: string; params: unknown[] } {
  const params: unknown[] = []
  const conditions: string[] = []
  const bind = (value: unknown) => ':' + params.push(value)
  const contains = (column: Column, value: string): string | undefined => {
    const name = columnRef(column.name)
    const type = column.type.toUpperCase()
    if (/^(BLOB|BFILE|RAW\b|LONG RAW)/.test(type)) return undefined
    if (/^BOOLEAN\b/.test(type)) {
      const yes = bind('TRUE')
      const no = bind('FALSE')
      const pattern = bind('%' + escapeLike(value) + '%')
      return 'CASE WHEN ' + name + ' THEN UPPER(' + yes + ') WHEN NOT ' + name + ' THEN UPPER(' + no + ') END LIKE UPPER(' + pattern + ") ESCAPE '!'"
    }
    if (/^(N?CLOB|JSON)\b/.test(type)) {
      const text = type.startsWith('JSON') ? 'JSON_SERIALIZE(' + name + ' RETURNING CLOB)' : name
      return 'DBMS_LOB.INSTR(UPPER(' + text + '), UPPER(' + bind(value) + ')) > 0'
    }
    const pattern = '%' + escapeLike(value) + '%'
    return 'UPPER(TO_CHAR(' + name + ')) LIKE UPPER(' + bind(pattern) + ") ESCAPE '!'"
  }

  for (const { column, filter } of query.filters) {
    const name = columnRef(column)
    const metadata = query.columns.find(c => c.name === column) ?? { name: column, type: '' }
    if (filter.op === 'null' || filter.op === 'notnull') {
      conditions.push(name + (filter.op === 'null' ? ' IS NULL' : ' IS NOT NULL'))
    } else if (filter.op === 'contains') {
      const condition = contains(metadata, filter.value)
      if (condition) conditions.push(condition)
    } else {
      if (!('value' in filter)) continue
      const type = metadata.type.toUpperCase()
      const op = comparisons[filter.op]
      if (/^N?CLOB\b/.test(type)) {
        const convert = type.startsWith('NCLOB') ? 'TO_NCLOB' : 'TO_CLOB'
        conditions.push('DBMS_LOB.COMPARE(' + name + ', ' + convert + '(' + bind(filter.value) + ')) ' + op + ' 0')
      } else {
        const value = bind(filter.value)
        conditions.push(name + ' ' + op + ' ' + temporalBind(value, type))
      }
    }
  }
  if (query.search) {
    const parts = query.columns.map(column => contains(column, query.search!)).filter((part): part is string => Boolean(part))
    conditions.push('(' + (parts.length ? parts.join(' OR ') : '1 = 0') + ')')
  }
  if (query.where?.trim()) conditions.push('(' + query.where + ')')

  return {
    sql: 'FROM ' + quoteIdent(query.schema) + '.' + quoteIdent(query.table) + ' ' + tableAlias
      + (conditions.length ? ' WHERE ' + conditions.join(' AND ') : ''),
    params,
  }
}

function escapeLike(value: string): string {
  return value.replace(/[!%_]/g, '!$&')
}

export function pageSql(query: TablePageQuery): { sql: string; params: unknown[] } {
  const { sql, params } = fromWhere(query)
  const projection = query.columns.length
    ? query.columns.map(column => {
      const name = columnRef(column.name)
      const format = temporalFormat(column.type)
      return format ? "TO_CHAR(" + name + ", '" + format + "') AS " + quoteIdent(column.name) : name
    }).join(', ')
    : tableAlias + '.*'
  const order = query.sort.length
    ? ' ORDER BY ' + query.sort.map(sort => columnRef(sort.column) + (sort.dir === 'desc' ? ' DESC' : ' ASC')).join(', ')
    : ''
  const offset = params.push(query.offset)
  const limit = params.push(query.limit)
  return {
    sql: 'SELECT ' + projection + ' ' + sql + order + ' OFFSET :' + offset + ' ROWS FETCH NEXT :' + limit + ' ROWS ONLY',
    params,
  }
}

export function countSql(query: TableQuery): { sql: string; params: unknown[] } {
  const { sql, params } = fromWhere(query)
  return { sql: 'SELECT COUNT(*) ' + sql, params }
}
