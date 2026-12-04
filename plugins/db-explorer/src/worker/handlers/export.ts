import type { FilterSpec, SortSpec, TableSort } from '../../shared/model.ts'
import type { ExportFormat, ExportSource } from '../../shared/protocol.ts'
import { appError, LIMITS } from '../../shared/protocol.ts'
import { buildExport, buildExportAsync } from '../exports.ts'
import type { WorkerContext } from './context.ts'
import { columnsOnly, requireConn, tableDetail } from './context.ts'
import { toTableQuery } from './table.ts'

function isResultSource(source: ExportSource): source is { resultId: string } {
  return typeof (source as { resultId?: unknown }).resultId === 'string'
}

function tableSort(value: unknown): TableSort | undefined {
  if (!Array.isArray(value)) return undefined
  return value.flatMap(item => {
    if (!item || typeof item !== 'object') return []
    const column = (item as Record<string, unknown>).column
    const dir = (item as Record<string, unknown>).dir
    if (typeof column !== 'string' || (dir !== 'asc' && dir !== 'desc')) return []
    return [{ column, dir }]
  })
}

export function registerExportHandlers(context: WorkerContext): void {
  const { orca, sessions, results, exports } = context
  orca.panels.handle('export.start', async input => {
    if (!input.source || !['csv', 'json', 'sql', 'markdown'].includes(input.format)) throw appError('invalid', 'Export source or format is invalid')
    let built: ReturnType<typeof buildExport>
    let tableName = input.tableName
    let sourceTruncated = false

    if (isResultSource(input.source)) {
      const sort = input.sort as SortSpec | undefined
      const filter = input.filter as FilterSpec | undefined
      const columns = results.columns(input.source.resultId)
      const rows = results.rows(input.source.resultId, sort, filter)
      const meta = results.meta(input.source.resultId)
      sourceTruncated = meta.truncated
      if (!tableName) tableName = meta.sourceTable?.table ?? 'result'
      const quoteIdent = context.jobs.quoteIdentForResult(input.source.resultId) ?? (name => name)
      built = buildExport(columns, rows, {
        format: input.format as ExportFormat,
        tableName: tableName ?? 'result',
        quoteIdent,
        maxRows: LIMITS.exportMaxRows,
        maxBytes: LIMITS.exportMaxBytes
      })
    } else {
      const source = input.source
      const conn = requireConn(source.conn)
      const schema = source.schema
      const table = source.table
      if (!schema || !table) throw appError('invalid', 'Schema and table are required')
      const detail = await tableDetail(context, conn, schema, table)
      const sort = tableSort(input.sort)
      const filter = input.filter
      if (!tableName) tableName = table
      built = await sessions.withMeta(conn, async (session, driver) => {
        async function* tableRows(): AsyncGenerator<import('../../shared/model.ts').RawValue[]> {
          let offset = 0
          while (offset <= LIMITS.exportMaxRows) {
            const pageSize = Math.min(1000, LIMITS.exportMaxRows + 1 - offset)
            const query = toTableQuery(schema, table, detail.columns, sort, filter, detail.indexes)
            const page = driver.pageSql({ ...query, offset, limit: pageSize })
            const outcome = await session.execute(page.sql, { maxRows: pageSize, params: page.params })
            if (outcome.kind !== 'rows') throw appError('driver', 'Table export query did not return rows')
            for (const row of outcome.rows) {
              offset++
              yield row
            }
            if (outcome.truncated) sourceTruncated = true
            if (outcome.truncated || outcome.rows.length === 0 || outcome.rows.length < pageSize) return
          }
        }

        return buildExportAsync(columnsOnly(detail.columns), tableRows(), {
          format: input.format as ExportFormat,
          tableName: tableName ?? 'result',
          quoteIdent: driver.quoteIdent.bind(driver),
          maxRows: LIMITS.exportMaxRows,
          maxBytes: LIMITS.exportMaxBytes
        })
      })
    }

    const truncated = built.truncated || sourceTruncated
    const stored = exports.put(built.text, { rows: built.rows, truncated })
    return { ...stored, rows: built.rows, truncated }
  })

  orca.panels.handle('export.chunk', input => ({ data: exports.chunk(input.exportId, input.index) }))
}
