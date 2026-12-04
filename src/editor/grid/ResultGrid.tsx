import { useCallback, useEffect, useMemo, useState } from 'preact/hooks'
import type { JSX, TargetedEvent } from 'preact'
import type { Column, FilterSpec, SortSpec } from '../../shared/model.ts'
import type { ExportFormat } from '../../shared/protocol.ts'
import type { EditorServices, RequestInput } from '../services.ts'
import { runExport } from '../export/runExport.ts'
import type { ExportReadyState } from '../export/runExport.ts'
import { Grid } from './Grid.tsx'
import { formatRowCount } from '../row-count.ts'
import type { GridFilterState, GridPage, GridSortState, GridSource } from './types.ts'
import type { GridInspectorSelection } from '../shell/state.ts'

export function ResultGrid(props: {
  resultId: string
  columns: Column[]
  rowCount: number
  truncated: boolean
  onFetchAll?(): void
  services: EditorServices
  tabId: string
  isActive: boolean
  onSelectionChange(selection: Omit<GridInspectorSelection, 'tabId'>): void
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
      const page = await props.services.request('result.page', {
        resultId: props.resultId,
        offset,
        limit,
        sort: sort as SortSpec,
        filter: protocolFilter
      })
      return {
        rows: page.rows,
        total: page.filteredRows,
        hasMore: offset + page.rows.length < page.filteredRows
      }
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
      else if (result.state === 'saved') props.services.notify(`Exported ${formatRowCount(result.rows)}${result.truncated ? ' (truncated)' : ''}`)
    } catch (error) {
      props.services.notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [props.resultId, props.services, protocolFilter, sort, sqlTableName])

  const toolbar = <>
    <label class="dbx-grid-inline-field"><span>SQL table</span><input value={sqlTableName} aria-label="SQL INSERT table name" onInput={(event: TargetedEvent<HTMLInputElement>) => setSqlTableName(event.currentTarget.value)} /></label>
    {props.truncated && props.onFetchAll && <button type="button" onClick={props.onFetchAll}>Fetch all</button>}
    {readyExport && <span class="dbx-export-status">{readyExport.truncated ? `Export ready · ${formatRowCount(readyExport.rows)} · truncated` : `Export ready · ${formatRowCount(readyExport.rows)}`}</span>}
    {readyExport && <button type="button" onClick={() => {
      void readyExport.save().then(result => {
        setReadyExport(null)
        if (result.state === 'saved') props.services.notify(`Exported ${formatRowCount(result.rows)}${result.truncated ? ' (truncated)' : ''}`)
      }).catch(error => props.services.notify(error instanceof Error ? error.message : String(error), 'error'))
    }}>Save…</button>}
  </>

  return <Grid source={source} sort={sort} onSortChange={setSort} filter={filter} onFilterChange={setFilter} services={props.services} toolbar={toolbar} rowCountLabel={props.truncated ? count => `${count.toLocaleString()} of ${props.rowCount.toLocaleString()}+ rows (truncated)` : undefined} onExport={exportResult} onSelectionChange={props.isActive ? props.onSelectionChange : undefined} />
}
