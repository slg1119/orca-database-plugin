import type { FilterSpec, SortSpec, TableFilter, TableSort } from '../../shared/model.ts'
import type { ExportFormat, ExportSource } from '../../shared/protocol.ts'
import { appError, LIMITS } from '../../shared/protocol.ts'
import { buildExport } from '../exports.ts'
import type { WorkerContext } from './context.ts'
import { columnsOnly, requireConn, tableDetail } from './context.ts'
import { toTableQuery } from './table.ts'

function isResultSource(source: ExportSource): source is { resultId: string } {
  return typeof (source as { resultId?: unknown }).resultId === 'string'
}

function isTableSort(sort: SortSpec | TableSort | undefined): sort is TableSort {
  return sort === undefined || sort.every(item => typeof item.column === 'string')
}

export function registerExportHandlers(context: WorkerContext): void {
  const { orca, sessions, results, exports } = context
  orca.panels.handle('export.start', async input => {
    if (!input.source || !['csv', 'json', 'sql', 'markdown'].includes(input.format)) throw appError('invalid', 'Export source or format is invalid')
    let columns: import('../../shared/model.ts').Column[]
    let rows: Iterable<import('../../shared/model.ts').RawValue[]>
    let quoteIdent: (name: string) => string
    let tableName = input.tableName
    let sourceTruncated = false

    if (isResultSource(input.source)) {
      const sort = input.sort as SortSpec | undefined
      const filter = input.filter as FilterSpec | undefined
      columns = results.columns(input.source.resultId)
      rows = results.rows(input.source.resultId, sort, filter)
      const meta = results.meta(input.source.resultId)
      sourceTruncated = meta.truncated
      if (!tableName) tableName = meta.sourceTable?.table ?? 'result'
      quoteIdent = context.jobs.quoteIdentForResult(input.source.resultId) ?? (name => name)
    } else {
      const source = input.source
      const conn = requireConn(source.conn)
      const schema = source.schema
      const table = source.table
      if (!schema || !table) throw appError('invalid', 'Schema and table are required')
      const detail = await tableDetail(context, conn, schema, table)
      const sort = isTableSort(input.sort) ? input.sort : undefined
      const filter = input.filter
      const allRows: import('../../shared/model.ts').RawValue[][] = []
      let driverQuoteIdent: (name: string) => string = name => name
      const truncatedByLimit = await sessions.withMeta(conn, async (session, driver) => {
        driverQuoteIdent = driver.quoteIdent.bind(driver)
        let offset = 0
        while (allRows.length <= LIMITS.exportMaxRows) {
          const pageSize = Math.min(1000, LIMITS.exportMaxRows + 1 - allRows.length)
          if (pageSize <= 0) return true
          const query = toTableQuery(schema, table, detail.columns, sort, filter)
          const page = driver.pageSql({ ...query, offset, limit: pageSize })
          const outcome = await session.execute(page.sql, { maxRows: pageSize, params: page.params })
          if (outcome.kind !== 'rows') throw appError('driver', 'Table export query did not return rows')
          allRows.push(...outcome.rows)
          offset += outcome.rows.length
          if (outcome.truncated || outcome.rows.length === 0 || outcome.rows.length < pageSize) return outcome.truncated
        }
        return allRows.length > LIMITS.exportMaxRows
      })
      columns = columnsOnly(detail.columns)
      rows = allRows
      sourceTruncated = truncatedByLimit
      if (!tableName) tableName = table
      quoteIdent = driverQuoteIdent
    }

    const built = buildExport(columns, rows, {
      format: input.format as ExportFormat,
      tableName: tableName ?? 'result',
      quoteIdent,
      maxRows: LIMITS.exportMaxRows,
      maxBytes: LIMITS.exportMaxBytes
    })
    const truncated = built.truncated || sourceTruncated
    const stored = exports.put(built.text, { rows: built.rows, truncated })
    return { ...stored, rows: built.rows, truncated }
  })

  orca.panels.handle('export.chunk', input => ({ data: exports.chunk(input.exportId, input.index) }))
}
