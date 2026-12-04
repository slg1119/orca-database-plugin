import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { JSX } from 'preact'
import type { Column, ConnectionConfig } from '../../shared/model.ts'
import type { ExportFormat } from '../../shared/protocol.ts'
import { displayCell } from '../../shared/format.ts'
import type { EditorServices, RequestInput } from '../services.ts'
import { Grid } from '../grid/Grid.tsx'
import type { GridFilterState, GridPage, GridSortState, GridSource } from '../grid/types.ts'
import type { GridInspectorSelection } from '../shell/state.ts'
import { activeResultStatus } from '../shell/state.ts'
import { formatRowCount } from '../row-count.ts'

export function MongoCollectionTab(props: {
  conn: ConnectionConfig
  database: string
  collection: string
  services: EditorServices
  tabId: string
  isActive: boolean
  onSelectionChange(selection: Omit<GridInspectorSelection, 'tabId'>): void
}): JSX.Element {
  const [filterDraft, setFilterDraft] = useState('')
  const [sortDraft, setSortDraft] = useState('')
  const [projectionDraft, setProjectionDraft] = useState('')
  const [filter, setFilter] = useState('')
  const [sortText, setSortText] = useState('')
  const [projection, setProjection] = useState('')
  const [count, setCount] = useState<number | null>(null)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [busyExport, setBusyExport] = useState(false)
  const [error, setError] = useState('')
  const [sort, setSort] = useState<GridSortState>([])
  const [gridFilter, setGridFilter] = useState<GridFilterState>({ columns: {}, search: '' })
  const documentRequest = useRef(0)
  const knownColumns = useRef<Column[]>([])
  const knownRows = useRef(new Map<number, import('../../shared/model.ts').Cell[]>())

  const source: GridSource = useMemo(() => ({
    columns: knownColumns.current,
    async load(offset: number, limit: number): Promise<GridPage> {
      const started = Date.now()
      const answer = await props.services.withPassword(props.conn, () => props.services.request('mongo.collection.page', {
        conn: props.conn,
        database: props.database,
        collection: props.collection,
        filter: filter || undefined,
        sort: sortText || undefined,
        projection: projection || undefined,
        columns: knownColumns.current.length ? knownColumns.current : undefined,
        offset,
        limit: Math.min(200, limit)
      }))
      setCount(answer.count)
      setError('')
      if (props.isActive) activeResultStatus.value = { tabId: props.tabId, rowCount: answer.count, elapsedMs: Date.now() - started }
      knownColumns.current.splice(0, knownColumns.current.length, ...answer.columns)
      answer.rows.forEach((row, index) => knownRows.current.set(offset + index, row))
      return { rows: answer.rows, total: answer.count, hasMore: offset + answer.rows.length < answer.count }
    },
    async cell(row: number, col: number): Promise<{ value: string | null; kind: 'text' | 'hex' }> {
      const value = knownRows.current.get(row)?.[col]
      return { value: value == null ? null : displayCell(value), kind: 'text' }
    }
  }), [props.conn, props.database, props.collection, props.services, props.isActive, props.tabId, filter, sortText, projection, refreshVersion])

  useEffect(() => { setCount(null); setError('') }, [props.conn.id, props.database, props.collection, filter, sortText, projection, refreshVersion])

  const inspectDocument = useCallback((selection: Omit<GridInspectorSelection, 'tabId'>) => {
    props.onSelectionChange(selection)
    if (selection.rowIndex === null) return
    const requestId = ++documentRequest.current
    void props.services.withPassword(props.conn, () => props.services.request('mongo.collection.document', {
      conn: props.conn,
      database: props.database,
      collection: props.collection,
      filter: filter || undefined,
      sort: sortText || undefined,
      projection: projection || undefined,
      offset: selection.rowIndex!
    })).then(answer => {
      if (requestId === documentRequest.current) props.onSelectionChange({ ...selection, documentJson: answer.document })
    }).catch(() => {
      if (requestId === documentRequest.current) props.onSelectionChange({ ...selection, documentJson: null })
    })
  }, [props.conn, props.database, props.collection, props.onSelectionChange, props.services, filter, sortText, projection])

  async function exportCollection(format: ExportFormat): Promise<void> {
    if (format !== 'json' && format !== 'csv') {
      props.services.notify('MongoDB collections export as JSON or CSV.', 'info')
      return
    }
    setBusyExport(true)
    try {
      const result = await props.services.withPassword(props.conn, () => props.services.request('mongo.export.start', {
        conn: props.conn,
        database: props.database,
        collection: props.collection,
        filter: filter || undefined,
        sort: sortText || undefined,
        projection: projection || undefined,
        format
      }))
      let data = ''
      for (let index = 0; index < result.chunks; index += 1) {
        data += (await props.services.request('export.chunk', { exportId: result.exportId, index })).data
      }
      const saved = await props.services.saveAs({
        suggestedName: `${props.collection}.${format}`,
        mimeType: format === 'json' ? 'application/json' : 'text/csv',
        data
      })
      if (saved.status === 'saved') props.services.notify(`Exported ${formatRowCount(result.rows)}${result.truncated ? ' (truncated)' : ''}`)
    } catch (exportError) {
      props.services.notify(exportError instanceof Error ? exportError.message : String(exportError), 'error')
    } finally {
      setBusyExport(false)
    }
  }

  const toolbar = <>
    <span class="nosql-result-summary">{count === null ? 'Count pending' : `${count.toLocaleString()} ${count === 1 ? 'document' : 'documents'}`}</span>
      <button type="button" onClick={() => { knownColumns.current.length = 0; knownRows.current.clear(); setRefreshVersion(value => value + 1) }}>Refresh</button>
    <button type="button" disabled={busyExport} title="Export the whole collection as JSON" onClick={() => void exportCollection('json')}>{busyExport ? 'Exporting…' : 'All JSON'}</button>
    <button type="button" disabled={busyExport} title="Export the whole collection as CSV" onClick={() => void exportCollection('csv')}>All CSV</button>
  </>

  return <section class="mongo-collection-tab">
    <header class="nosql-object-heading"><div><p class="eyebrow">MONGODB COLLECTION · {props.database}</p><h1>{props.collection}</h1></div><span>{count === null ? '— documents' : `${count.toLocaleString()} ${count === 1 ? 'document' : 'documents'}`}</span></header>
    <div class="mongo-query-fields">
      <label>Filter · relaxed EJSON<input value={filterDraft} placeholder={'{"active": true}'} onInput={event => setFilterDraft(event.currentTarget.value)} /></label>
      <label>Sort<input value={sortDraft} placeholder={'{"createdAt": -1}'} onInput={event => setSortDraft(event.currentTarget.value)} /></label>
      <label>Projection<input value={projectionDraft} placeholder={'{"name": 1, "email": 1}'} onInput={event => setProjectionDraft(event.currentTarget.value)} /></label>
      <button type="button" class="primary" onClick={() => { knownColumns.current.length = 0; knownRows.current.clear(); setFilter(filterDraft.trim()); setSortText(sortDraft.trim()); setProjection(projectionDraft.trim()); setSort([]); setGridFilter({ columns: {}, search: '' }); setRefreshVersion(value => value + 1) }}>Apply</button>
    </div>
    {error && <div class="nosql-error" role="alert">{error}<button type="button" onClick={() => setRefreshVersion(value => value + 1)}>Retry</button></div>}
    <Grid source={source} sort={sort} onSortChange={setSort} filter={gridFilter} onFilterChange={setGridFilter} services={props.services} toolbar={toolbar} onExport={format => void exportCollection(format)} onSelectionChange={props.isActive ? inspectDocument : undefined} />
  </section>
}
