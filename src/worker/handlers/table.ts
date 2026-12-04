import type { Cell, ColumnFilter, IndexInfo, TableFilter, TableSort } from '../../shared/model.ts'
import { fullValue, toCell } from '../../shared/format.ts'
import { parseColumnFilter } from '../../shared/filters.ts'
import { appError, LIMITS } from '../../shared/protocol.ts'
import type { Driver, TableQuery } from '../drivers/driver.ts'
import type { WorkerContext } from './context.ts'
import { columnsOnly, requireConn, tableDetail } from './context.ts'

function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) throw appError('invalid', `${label} is required`)
  return value
}

export function toTableQuery(
  schema: string,
  table: string,
  columns: import('../../shared/model.ts').ColumnInfo[],
  sort?: TableSort,
  filter?: TableFilter,
  indexes: IndexInfo[] = []
): TableQuery {
  const names = new Set(columns.map(column => column.name))
  const validSort = (sort ?? []).filter(item => names.has(item.column)).map(item => ({ column: item.column, dir: item.dir }))
  const primaryColumns = indexes.find(index => index.primary)?.columns.filter(name => names.has(name)) ?? []
  const sortColumns = new Set(validSort.map(item => item.column))
  const stableSort = validSort.length === 0
    ? primaryColumns.map(column => ({ column, dir: 'asc' as const }))
    : [...validSort, ...primaryColumns.filter(column => !sortColumns.has(column)).map(column => ({ column, dir: 'asc' as const }))]
  const filters = Object.entries(filter?.columns ?? []).flatMap(([column, text]) => {
    if (!names.has(column)) return []
    const parsed = parseColumnFilter(text)
    return parsed ? [{ column, filter: parsed }] : []
  })
  return {
    schema,
    table,
    columns: columnsOnly(columns),
    sort: stableSort,
    filters,
    ...(filter?.search?.trim() ? { search: filter.search.trim() } : {}),
    ...(filter?.where?.trim() ? { where: filter.where.trim() } : {})
  }
}

function boundedValue(value: import('../../shared/model.ts').RawValue): { value: string | null; kind: 'text' | 'hex' } {
  let answer = fullValue(value)
  if (Buffer.byteLength(JSON.stringify(answer)) <= LIMITS.answerBudgetBytes) return answer
  const text = answer.value ?? ''
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    const candidate = { ...answer, value: text.slice(0, mid) }
    if (Buffer.byteLength(JSON.stringify(candidate)) <= LIMITS.answerBudgetBytes) low = mid
    else high = mid - 1
  }
  if (answer.kind === 'text' && /[\uD800-\uDBFF]$/.test(text.slice(0, low))) low--
  answer = { ...answer, value: text.slice(0, low) }
  return answer
}

function asCellValue(value: unknown): import('../../shared/model.ts').RawValue {
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' || value instanceof Uint8Array) return value
  return value === undefined ? null : String(value)
}

export function registerTableHandlers(context: WorkerContext): void {
  const { orca, sessions } = context
  orca.panels.handle('table.page', async input => {
    const conn = requireConn(input?.conn)
    const schema = requiredText(input.schema, 'Schema')
    const table = requiredText(input.table, 'Table')
    if (!Number.isInteger(input.offset) || input.offset < 0 || !Number.isInteger(input.limit) || input.limit < 1) {
      throw appError('invalid', 'Table offset and limit are invalid')
    }
    const limit = Math.min(input.limit, LIMITS.pageRows)
    const detail = await tableDetail(context, conn, schema, table)
    const sort = input.sort
    const filter = input.filter
    return sessions.withMeta(conn, async (session, driver) => {
      const query = toTableQuery(schema, table, detail.columns, sort, filter, detail.indexes)
      const page = driver.pageSql({ ...query, offset: input.offset, limit: limit + 1 })
      const outcome = await session.execute(page.sql, { maxRows: limit + 1, params: page.params })
      if (outcome.kind !== 'rows') throw appError('driver', 'Table page query did not return rows')
      const columns = columnsOnly(detail.columns)
      const sourceRows = outcome.rows.slice(0, limit)
      const rows: Cell[][] = []
      const sourceHasMore = outcome.rows.length > limit || outcome.truncated
      let hasMore = sourceHasMore
      for (const [index, row] of sourceRows.entries()) {
        rows.push(row.map(toCell))
        const candidateHasMore = sourceHasMore || index < sourceRows.length - 1
        const bytes = Buffer.byteLength(JSON.stringify({ columns, rows, hasMore: candidateHasMore }))
        if (bytes > LIMITS.answerBudgetBytes && rows.length > 1) {
          rows.pop()
          hasMore = true
          break
        }
        hasMore = candidateHasMore
      }
      return {
        columns,
        rows,
        hasMore
      }
    })
  })

  orca.panels.handle('table.count', async input => {
    const conn = requireConn(input?.conn)
    const schema = requiredText(input.schema, 'Schema')
    const table = requiredText(input.table, 'Table')
    const detail = await tableDetail(context, conn, schema, table)
    const filter = input.filter
    return sessions.withMeta(conn, async (session, driver) => {
      const query = toTableQuery(schema, table, detail.columns, undefined, filter, detail.indexes)
      const count = driver.countSql(query)
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        const timeout = new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => {
            void session.cancel()
            reject(new Error('Exact count exceeded 5 seconds'))
          }, 5_000)
        })
        const outcome = await Promise.race([session.execute(count.sql, { maxRows: 1, params: count.params }), timeout])
        if (outcome.kind === 'rows' && outcome.rows[0]?.[0] !== null && outcome.rows[0]?.[0] !== undefined) {
          const value = Number(outcome.rows[0][0])
          if (Number.isFinite(value) && value >= 0) return { count: value, exact: true }
        }
      } catch {
        // The planner estimate is the intentional fallback for timeout and count errors.
      } finally {
        if (timer !== undefined) clearTimeout(timer)
      }
      try {
        const estimate = await driver.introspect.estimatedCount(session, { schema, table })
        return { count: estimate ?? 0, exact: false }
      } catch {
        return { count: 0, exact: false }
      }
    })
  })

  orca.panels.handle('table.cell', async input => {
    const conn = requireConn(input?.conn)
    const schema = requiredText(input.schema, 'Schema')
    const table = requiredText(input.table, 'Table')
    const column = requiredText(input.column, 'Column')
    if (!input.key || typeof input.key !== 'object') throw appError('invalid', 'A primary key or row offset is required')
    const detail = await tableDetail(context, conn, schema, table)
    if (!detail.columns.some(item => item.name === column)) throw appError('invalid', `Unknown column ${column}`)
    return sessions.withMeta(conn, async (session, driver) => {
      let query: TableQuery
      let offset = 0
      const key = input.key
      if ('pk' in key) {
        const primaryKeys = detail.columns.filter(item => item.isPrimaryKey).map(item => item.name)
        if (!primaryKeys.length || primaryKeys.some(name => !(name in key.pk))) throw appError('invalid', 'Primary key values are incomplete')
        const filters = primaryKeys.map(name => {
          const value = key.pk[name]
          if (value === null || value === undefined) throw appError('invalid', 'Primary key value cannot be null')
          const filter: ColumnFilter = { op: 'eq', value: String(value) }
          return { column: name, filter }
        })
        query = { schema, table, columns: columnsOnly(detail.columns), sort: [], filters }
      } else {
        if (!Number.isInteger(key.offset) || key.offset < 0) throw appError('invalid', 'Row offset is invalid')
        offset = key.offset
        query = toTableQuery(schema, table, detail.columns, key.sort, key.filter, detail.indexes)
      }
      const page = driver.pageSql({ ...query, offset, limit: 1 })
      const outcome = await session.execute(page.sql, { maxRows: 1, params: page.params })
      if (outcome.kind !== 'rows') throw appError('driver', 'Table cell query did not return rows')
      const row = outcome.rows[0]
      if (!row) throw appError('invalid', 'Table row is no longer available')
      const columnIndex = detail.columns.findIndex(item => item.name === column)
      return boundedValue(asCellValue(row[columnIndex]))
    })
  })
}
