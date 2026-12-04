import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { JSX, TargetedKeyboardEvent } from 'preact'
import type { Cell, Column, TableFilter, TableSort, ConnectionConfig } from '../../shared/model.ts'
import type { ExportFormat } from '../../shared/protocol.ts'
import type { EditorServices, RequestInput } from '../services.ts'
import { runExport } from '../export/runExport.ts'
import type { ExportReadyState } from '../export/runExport.ts'
import { Grid } from '../grid/Grid.tsx'
import type { GridFilterState, GridPage, GridSortState, GridSource } from '../grid/types.ts'

type CountState = { count: number; exact: boolean } | null
type TablePageRequest = {
  conn: ConnectionConfig
  schema: string
  table: string
  offset: number
  limit: number
  sort?: TableSort
  filter?: TableFilter
}
type TableCellRequest = {
  conn: ConnectionConfig
  schema: string
  table: string
  key: { offset: number; sort?: TableSort; filter?: TableFilter }
  column: string
}

export function TableTab(props: { conn: ConnectionConfig; schema: string; table: string; services: EditorServices }): JSX.Element {
  const [sort, setSort] = useState<GridSortState>([])
  const [filter, setFilter] = useState<GridFilterState>({ columns: {}, search: '' })
  const [whereDraft, setWhereDraft] = useState('')
  const [where, setWhere] = useState('')
  const [whereError, setWhereError] = useState('')
  const [count, setCount] = useState<CountState>(null)
  const [countError, setCountError] = useState('')
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [sqlTableName, setSqlTableName] = useState(props.table)
  const [readyExport, setReadyExport] = useState<ExportReadyState | null>(null)
  const knownColumns = useRef<Column[]>([])
  const tableSort = useMemo<TableSort>(() => sort.map(({ column, dir }) => ({ column: knownColumns.current[column]?.name ?? String(column), dir })), [sort])
  const tableFilter: TableFilter = useMemo(() => ({
    columns: Object.fromEntries(Object.entries(filter.columns).map(([column, value]) => [knownColumns.current[Number(column)]?.name ?? column, value])),
    search: filter.search,
    ...(where.trim() ? { where: where.trim() } : {})
  }), [filter, where])
  const currentCount = useRef<CountState>(count)
  currentCount.current = count
  // The catalog's `orca.TableSort` conflicts by name with the plugin's array protocol type.
  const requestTablePage = props.services.request as unknown as (name: 'table.page', input: TablePageRequest) => Promise<{ columns: Column[]; rows: Cell[][]; hasMore: boolean }>
  const requestTableCell = props.services.request as unknown as (name: 'table.cell', input: TableCellRequest) => Promise<{ value: string | null; kind: 'text' | 'hex' }>

  useEffect(() => {
    let active = true
    setCount(null)
    setCountError('')
    void props.services.withPassword(props.conn, () => props.services.request('table.count', {
      conn: props.conn,
      schema: props.schema,
      table: props.table,
      filter: tableFilter
    })).then(answer => {
      if (active) setCount(answer)
    }).catch(error => {
      if (active) setCountError(error instanceof Error ? error.message : String(error))
    })
    return () => { active = false }
  }, [props.conn, props.schema, props.services, props.table, refreshVersion, tableFilter])

  const source: GridSource = useMemo(() => {
    const columns: Column[] = [...knownColumns.current]
    return {
      columns,
      async load(offset, limit): Promise<GridPage> {
        const rows: Cell[][] = []
        let hasMore = true
        try {
          while (rows.length < limit && hasMore) {
            const page = await props.services.withPassword(props.conn, () => requestTablePage('table.page', {
              conn: props.conn,
              schema: props.schema,
              table: props.table,
              offset: offset + rows.length,
              limit: limit - rows.length,
              // The Orca component catalog also exports `TableSort` with a different shape.
              sort: tableSort,
              filter: tableFilter
            }))
            columns.splice(0, columns.length, ...page.columns)
            knownColumns.current = page.columns
            rows.push(...page.rows)
            hasMore = page.hasMore
            if (!page.rows.length) break
          }
        } catch (error) {
          if (tableFilter.where) setWhereError(error instanceof Error ? error.message : String(error))
          throw error
        }
        const known = currentCount.current?.exact ? currentCount.current.count : null
        return { rows, total: known, hasMore }
      },
      async cell(row, col) {
        const column = columns[col]
        if (!column) throw new Error('Column is no longer available')
        return props.services.withPassword(props.conn, () => requestTableCell('table.cell', {
          conn: props.conn,
          schema: props.schema,
          table: props.table,
          key: { offset: row, sort: tableSort, filter: tableFilter },
          column: column.name
        }))
      }
    }
  }, [props.conn, props.schema, props.services, props.table, refreshVersion, tableSort, tableFilter, count])

  const applyWhere = (event: TargetedKeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return
    setWhere(event.currentTarget.value)
    setWhereError('')
    setReadyExport(null)
  }

  const exportTable = useCallback(async (format: ExportFormat) => {
    setReadyExport(null)
    const input = {
      source: { conn: props.conn, schema: props.schema, table: props.table },
      sort: tableSort,
      filter: tableFilter,
      format,
      ...(format === 'sql' ? { tableName: sqlTableName.trim() || props.table } : {})
    } as unknown as RequestInput<'export.start'>
    try {
      const result = await props.services.withPassword(props.conn, () => runExport(
        props.services,
        input,
        `${props.table}.${format === 'markdown' ? 'md' : format}`
      ))
      if (result.state === 'ready') setReadyExport(result)
      else if (result.state === 'saved') props.services.notify(`Exported ${result.rows.toLocaleString()} rows${result.truncated ? ' (truncated)' : ''}`)
    } catch (error) {
      props.services.notify(error instanceof Error ? error.message : String(error), 'error')
    }
  }, [props.conn, props.schema, props.services, props.table, tableSort, sqlTableName, tableFilter])

  const toolbar = <>
    <label class="dbx-grid-where"><span>WHERE</span><input value={whereDraft} placeholder="SQL filter fragment; press Enter" onInput={event => setWhereDraft(event.currentTarget.value)} onKeyDown={applyWhere} /></label>
    {count && <span class="dbx-table-count">{count.exact ? count.count.toLocaleString() : `≈${count.count.toLocaleString()}`} rows</span>}
    <button type="button" onClick={() => { setWhereError(''); setRefreshVersion(version => version + 1) }}>Refresh</button>
    <label class="dbx-grid-inline-field"><span>SQL table</span><input value={sqlTableName} aria-label="SQL INSERT table name" onInput={event => setSqlTableName(event.currentTarget.value)} /></label>
    {readyExport && <span class="dbx-export-status">{readyExport.truncated ? `Export ready · ${readyExport.rows.toLocaleString()} rows · truncated` : `Export ready · ${readyExport.rows.toLocaleString()} rows`}</span>}
    {readyExport && <button type="button" onClick={() => {
      void readyExport.save().then(result => {
        setReadyExport(null)
        if (result.state === 'saved') props.services.notify(`Exported ${result.rows.toLocaleString()} rows${result.truncated ? ' (truncated)' : ''}`)
      }).catch(error => props.services.notify(error instanceof Error ? error.message : String(error), 'error'))
    }}>Save…</button>}
  </>

  return <div class="dbx-table-tab">
    {whereError && <div role="alert" class="dbx-grid-error">{whereError}</div>}
    {countError && <div role="alert" class="dbx-grid-error">{countError}<button type="button" onClick={() => setRefreshVersion(version => version + 1)}>Retry count</button></div>}
    <Grid source={source} sort={sort} onSortChange={setSort} filter={filter} onFilterChange={setFilter} services={props.services} toolbar={toolbar} onExport={exportTable} />
  </div>
}
