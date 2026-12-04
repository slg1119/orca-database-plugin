import { useCallback, useEffect, useMemo, useState } from 'preact/hooks'
import type { JSX, TargetedEvent } from 'preact'
import type { Cell, Column, FilterSpec, SortSpec } from '../../shared/model.ts'
import type { ExportFormat } from '../../shared/protocol.ts'
import type { EditorServices, RequestInput } from '../services.ts'
import { runExport } from '../export/runExport.ts'
import type { ExportReadyState } from '../export/runExport.ts'
import { Grid } from './Grid.tsx'
import type { GridFilterState, GridPage, GridSortState, GridSource } from './types.ts'

export function ResultGrid(props: {
  resultId: string
  columns: Column[]
  rowCount: number
  truncated: boolean
  onFetchAll?(): void
  services: EditorServices
}): JSX.Element {
  const [sort, setSort] = useState<GridSortState>([])
  const [filter, setFilter] = useState<GridFilterState>({ columns: {}, search: '' })
  const [sqlTableName, setSqlTableName] = useState('result')
  const [readyExport, setReadyExport] = useState<ExportReadyState | null>(null)
  const protocolFilter: FilterSpec = useMemo(() => ({
    columns: Object.fromEntries(Object.entries(filter.columns).map(([column, value]) => [String(column), value])),
    search: filter.search
  }), [filter])
  const source: GridSource = useMemo(() => ({
    columns: props.columns,
    async load(offset, limit): Promise<GridPage> {
      const rows: Cell[][] = []
      let total = 0
      let hasMore = true
      while (rows.length < limit && hasMore) {
        const page = await props.services.request('result.page', {
          resultId: props.resultId,
          offset: offset + rows.length,
          limit: limit - rows.length,
          sort: sort as SortSpec,
          filter: protocolFilter
        })
        rows.push(...page.rows)
        total = page.filteredRows
        hasMore = offset + rows.length < total
        if (!page.rows.length) break
      }
      return { rows, total, hasMore }
    },
    async cell(row, col) {
      return props.services.request('result.cell', {
        resultId: props.resultId,
        row,
        col,
        sort: sort as SortSpec,
        filter: protocolFilter
      })
    }
  }), [props.columns, props.resultId, props.services, protocolFilter, sort])

  useEffect(() => () => {
    void props.services.request('result.release', { resultId: props.resultId }).catch(() => undefined)
  }, [props.resultId, props.services])

  const exportResult = useCallback(async (format: ExportFormat) => {
    setReadyExport(null)
    const input: RequestInput<'export.start'> = {
      source: { resultId: props.resultId },
      sort: sort as SortSpec,
      filter: protocolFilter,
      format,
      ...(format === 'sql' ? { tableName: sqlTableName.trim() || 'result' } : {})
    }
    try {
      const result = await runExport(props.services, input, `${sqlTableName.trim() || 'result'}.${format === 'markdown' ? 'md' : format === 'sql' ? 'sql' : format}`)
      if (result.state === 'ready') setReadyExport(result)
      else if (result.state === 'saved') props.services.notify(`Exported ${result.rows.toLocaleString()} rows${result.truncated ? ' (truncated)' : ''}`)
    } catch (error) {
      props.services.notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [props.resultId, props.services, protocolFilter, sort, sqlTableName])

  const toolbar = <>
    <label class="dbx-grid-inline-field"><span>SQL table</span><input value={sqlTableName} aria-label="SQL INSERT table name" onInput={(event: TargetedEvent<HTMLInputElement>) => setSqlTableName(event.currentTarget.value)} /></label>
    <span class="dbx-result-row-count">{props.rowCount.toLocaleString()} rows buffered</span>
    {props.truncated && <span class="dbx-result-truncated">truncated at {props.rowCount.toLocaleString()} rows</span>}
    {props.truncated && props.onFetchAll && <button type="button" onClick={props.onFetchAll}>Fetch all</button>}
    {readyExport && <span class="dbx-export-status">{readyExport.truncated ? `Export ready · ${readyExport.rows.toLocaleString()} rows · truncated` : `Export ready · ${readyExport.rows.toLocaleString()} rows`}</span>}
    {readyExport && <button type="button" onClick={() => {
      void readyExport.save().then(result => {
        setReadyExport(null)
        if (result.state === 'saved') props.services.notify(`Exported ${result.rows.toLocaleString()} rows${result.truncated ? ' (truncated)' : ''}`)
      }).catch(error => props.services.notify(error instanceof Error ? error.message : String(error), 'error'))
    }}>Save…</button>}
  </>

  return <Grid source={source} sort={sort} onSortChange={setSort} filter={filter} onFilterChange={setFilter} services={props.services} toolbar={toolbar} onExport={exportResult} />
}
