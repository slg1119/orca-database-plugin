import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { ComponentChildren, JSX, TargetedClipboardEvent, TargetedKeyboardEvent, TargetedMouseEvent } from 'preact'
import type { Cell } from '../../shared/model.ts'
import type { ExportFormat } from '../../shared/protocol.ts'
import { displayCell } from '../../shared/format.ts'
import { LIMITS } from '../../shared/protocol.ts'
import type { EditorServices } from '../services.ts'
import {
  PageCache,
  aggregateSelection,
  createSelection,
  cycleSort,
  estimateColumnWidths,
  isCellSelected,
  isRowSelected,
  reduceFilterDraft,
  selectedRows,
  selectionToTsvFromMap,
  aggregateSelectionFromMap,
  selectAllLoaded,
  selectCell,
  selectRow
} from './gridLogic.ts'
import type { FilterDraftState, GridSelection } from './gridLogic.ts'
import type { GridFilterState, GridPage, GridSortState, GridSource } from './types.ts'
import { formatRowCount } from '../row-count.ts'
import { formatAggregateValues } from './aggregate.ts'

const rowHeight = 30
const headerHeight = 60
const overscan = 8
const numericColumn = /(?:^|\b)(?:tinyint|smallint|mediumint|int|integer|bigint|decimal|numeric|number|real|float|double|binary_float|binary_double)(?:\b|\()/i

type ContextMenuState = { x: number; y: number; row: number; col: number }
type CopyBuffer = { source: GridSource; selection: GridSelection; rows: Map<number, Cell[]> }
type Props = {
  source: GridSource
  sort: GridSortState
  onSortChange(next: GridSortState): void
  filter: GridFilterState
  onFilterChange(next: GridFilterState): void
  services: EditorServices
  toolbar?: ComponentChildren
  onExport?(format: ExportFormat): void
}

function cellClass(cell: Cell | undefined, rightAligned: boolean): string {
  const classes = ['dbx-grid-cell']
  if (cell === null) classes.push('is-null')
  if (rightAligned) classes.push('is-number')
  return classes.join(' ')
}

function sqlLiteral(value: Cell | undefined): string | null {
  if (value === undefined) return null
  if (value === null) return 'NULL'
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (typeof value === 'object') return null
  if (/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value)) return value
  return `'${value.replaceAll("'", "''")}'`
}

function selectedColumnIndexes(selection: GridSelection, columnCount: number): number[] {
  if (selection.allLoaded || (selection.rowAnchor !== null && selection.rowFocus !== null)) {
    return Array.from({ length: columnCount }, (_, index) => index)
  }
  if (!selection.anchor || !selection.focus) return []
  const left = Math.max(0, Math.min(selection.anchor.col, selection.focus.col))
  const right = Math.min(columnCount - 1, Math.max(selection.anchor.col, selection.focus.col))
  return Array.from({ length: Math.max(0, right - left + 1) }, (_, index) => left + index)
}

export function Grid(props: Props): JSX.Element {
  const { source, services } = props
  const cache = useMemo(() => new PageCache(source, LIMITS.pageRows, 40), [source])
  const pageRequests = useMemo(() => new Map<number, Promise<GridPage | undefined>>(), [cache])
  const scrollRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const dragSelection = useRef(false)
  const copyBuffer = useRef<CopyBuffer | null>(null)
  const selectionRevision = useRef(0)

  const [pageData, setPageData] = useState<{ cache: PageCache; rows: Map<number, Cell[]>; total: number | null; hasMore: boolean; hasMorePage: number; error: string }>(() => ({
    cache, rows: new Map(), total: null, hasMore: false, hasMorePage: -1, error: ''
  }))
  const pageState = pageData.cache === cache ? pageData : { cache, rows: new Map<number, Cell[]>(), total: null, hasMore: false, hasMorePage: -1, error: '' }
  const rows = pageState.rows
  const loadedEnd = rows.size ? Math.max(...rows.keys()) + 1 : 0
  const rowCount = pageState.total ?? (pageState.hasMore ? Math.max(loadedEnd + LIMITS.pageRows, LIMITS.pageRows) : loadedEnd)
  const [viewport, setViewport] = useState({ top: 0, height: 480 })
  const [widthData, setWidthData] = useState<{ source: GridSource; widths: number[] } | null>(null)
  const widths = widthData?.source === source && widthData.widths.length === source.columns.length ? widthData.widths : []
  const [selectionData, setSelectionData] = useState<{ source: GridSource; selection: GridSelection }>(() => ({ source, selection: createSelection() }))
  const selection = selectionData.source === source ? selectionData.selection : createSelection()
  const [draftState, setDraftState] = useState<FilterDraftState>(() => ({ filter: props.filter, draftColumns: { ...props.filter.columns }, draftSearch: props.filter.search }))
  const draftRef = useRef(draftState)
  const columnTimers = useRef(new Map<number, number>())
  const searchTimer = useRef<number | undefined>(undefined)
  const [valueOpen, setValueOpen] = useState(false)
  const [recordOpen, setRecordOpen] = useState(false)
  const [wholeValue, setWholeValue] = useState<{ value: string | null; kind: 'text' | 'hex' } | null>(null)
  const [valueError, setValueError] = useState('')
  const [copyStatus, setCopyStatus] = useState('')
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null)
  const [loadedRevision, setLoadedRevision] = useState(0)

  const requestPage = useCallback((pageIndex: number): Promise<GridPage | undefined> => {
    const existing = pageRequests.get(pageIndex)
    if (existing) return existing
    const request = cache.getPage(pageIndex).then(page => {
      setPageData(current => {
        const base = current.cache === cache ? current : { cache, rows: new Map<number, Cell[]>(), total: null, hasMore: false, hasMorePage: -1, error: '' }
        const nextTotal = page.total === null ? base.total : page.total
        return {
          cache,
          rows: cache.getLoadedRows(),
          total: nextTotal,
          hasMore: pageIndex >= base.hasMorePage ? page.hasMore : base.hasMore,
          hasMorePage: Math.max(pageIndex, base.hasMorePage),
          error: ''
        }
      })
      setLoadedRevision(revision => revision + 1)
      return page
    }).catch(error => {
      const message = error instanceof Error ? error.message : String(error)
      setPageData(current => ({
        cache,
        rows: current.cache === cache ? current.rows : new Map(),
        total: current.cache === cache ? current.total : null,
        hasMore: current.cache === cache && current.hasMore,
        hasMorePage: current.cache === cache ? current.hasMorePage : -1,
        error: message
      }))
      return undefined
    }).finally(() => pageRequests.delete(pageIndex))
    pageRequests.set(pageIndex, request)
    return request
  }, [cache, pageRequests])

  useEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollTop = 0
    setViewport({ top: 0, height: scrollRef.current?.clientHeight ?? 480 })
    setPageData({ cache, rows: new Map(), total: null, hasMore: false, hasMorePage: -1, error: '' })
    setSelectionData({ source, selection: createSelection() })
    copyBuffer.current = null
    selectionRevision.current++
    setWidthData(null)
    setContextMenu(null)
    void requestPage(0)
  }, [cache, requestPage, source])

  useEffect(() => {
    const draftColumns = { ...props.filter.columns }
    for (const column of columnTimers.current.keys()) {
      const draft = draftRef.current.draftColumns[column]
      if (draft !== undefined) draftColumns[column] = draft
    }
    const draftSearch = searchTimer.current === undefined ? props.filter.search : draftRef.current.draftSearch
    const next = { filter: props.filter, draftColumns, draftSearch }
    draftRef.current = next
    setDraftState(next)
  }, [props.filter])

  useEffect(() => () => {
    for (const timer of columnTimers.current.values()) window.clearTimeout(timer)
    columnTimers.current.clear()
    if (searchTimer.current !== undefined) window.clearTimeout(searchTimer.current)
  }, [])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const updateSize = () => setViewport(current => ({ ...current, height: element.clientHeight || 480 }))
    updateSize()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(updateSize)
    observer?.observe(element)
    return () => observer?.disconnect()
  }, [])

  const startRow = Math.max(0, Math.floor(Math.max(0, viewport.top - headerHeight) / rowHeight) - overscan)
  const visibleCount = Math.ceil(viewport.height / rowHeight) + overscan * 2
  const endRow = Math.min(rowCount, startRow + visibleCount)

  useEffect(() => {
    if (rowCount === 0) return
    const firstPage = Math.floor(startRow / LIMITS.pageRows)
    const lastPage = Math.floor(Math.max(startRow, endRow - 1) / LIMITS.pageRows)
    for (let page = firstPage; page <= lastPage; page++) void requestPage(page)
    if (pageState.hasMore && rowCount > 0 && endRow >= rowCount - overscan) {
      const nextPage = Math.floor(Math.max(0, rowCount - 1) / LIMITS.pageRows) + 1
      void requestPage(nextPage)
    }
  }, [endRow, loadedRevision, pageState.hasMore, requestPage, rowCount, startRow])

  useEffect(() => {
    if (!widths.length && rows.size) {
      const firstRows = [...rows.entries()].sort(([a], [b]) => a - b).slice(0, 30).map(([, row]) => row)
      setWidthData({ source, widths: estimateColumnWidths(source.columns, firstRows) })
    }
  }, [rows, source, widths.length])

  const activeRow = selection.focus?.row ?? selection.rowFocus ?? null
  const activeCol = selection.focus?.col ?? 0
  useEffect(() => {
    if (!valueOpen || activeRow === null || !source.columns[activeCol]) {
      setWholeValue(null)
      return
    }
    let alive = true
    setValueError('')
    void source.cell(activeRow, activeCol).then(answer => {
      if (alive) setWholeValue(answer)
    }).catch(error => {
      if (alive) setValueError(error instanceof Error ? error.message : String(error))
    })
    return () => { alive = false }
  }, [activeCol, activeRow, source, valueOpen])

  const applySelection = (next: GridSelection) => {
    copyBuffer.current = null
    selectionRevision.current++
    setCopyStatus('')
    setSelectionData({ source, selection: next })
  }

  const missingPagesFor = (target: GridSelection): number[] => {
    const selected = selectedRows(target, Math.max(rowCount, loadedEnd))
    const loaded = cache.getLoadedRows()
    return [...new Set(selected.filter(row => !loaded.has(row)).map(row => Math.floor(row / LIMITS.pageRows)))].sort((a, b) => a - b)
  }

  const copyText = (text: string) => {
    const copied = services.copyText(text)
    setCopyStatus(copied ? 'Copied' : 'Copy unavailable')
    if (!copied) services.notify('Could not copy to the clipboard', 'error')
    return copied
  }

  const copySelection = (options: { headers?: boolean; rowsOnly?: boolean; sqlIn?: boolean } = {}) => {
    let target = selection
    if (options.rowsOnly) {
      const rowsToCopy = selectedRows(target, Math.max(rowCount, loadedEnd))
      if (!rowsToCopy.length && activeRow !== null) rowsToCopy.push(activeRow)
      if (!target.allLoaded) {
        if (rowsToCopy.length) target = selectRow(createSelection(), rowsToCopy[0]!)
        if (rowsToCopy.length > 1) target = selectRow(target, rowsToCopy[rowsToCopy.length - 1]!, true)
      }
    }
    const rowIndexes = selectedRows(target, Math.max(rowCount, loadedEnd))
    const columnIndexes = selectedColumnIndexes(target, source.columns.length)
    if (!rowIndexes.length || !columnIndexes.length) return
    const staged = copyBuffer.current?.source === source && copyBuffer.current.selection === target ? copyBuffer.current.rows : null
    const missing = staged ? [] : missingPagesFor(target)
    if (missing.length) {
      if (target !== selection) applySelection(target)
      const generation = selectionRevision.current
      const stagedRows = new Map<number, Cell[]>()
      const rowsByPage = new Map<number, number[]>()
      for (const row of rowIndexes) {
        const page = Math.floor(row / LIMITS.pageRows)
        const pageRows = rowsByPage.get(page) ?? []
        pageRows.push(row)
        rowsByPage.set(page, pageRows)
      }
      const loaded = cache.getLoadedRows()
      for (const row of rowIndexes) {
        const value = loaded.get(row)
        if (value) stagedRows.set(row, value)
      }
      setCopyStatus('Loading selected rows…')
      void (async () => {
        for (const page of missing) {
          const loadedPage = await requestPage(page)
          if (generation !== selectionRevision.current) return
          if (!loadedPage) {
            setCopyStatus('Could not load every selected row')
            return
          }
          for (const row of rowsByPage.get(page) ?? []) {
            const value = loadedPage.rows[row - page * LIMITS.pageRows]
            if (value) stagedRows.set(row, value)
          }
          if (rowIndexes.some(row => Math.floor(row / LIMITS.pageRows) === page && !stagedRows.has(row))) {
            setCopyStatus('Could not load every selected row')
            return
          }
        }
        if (generation !== selectionRevision.current) return
        copyBuffer.current = { source, selection: target, rows: stagedRows }
        setCopyStatus('Copy ready — press ⌘C again')
        services.notify('Copy ready — press ⌘C again', 'info')
      })()
      return
    }
    const copyRows = staged ?? cache.getLoadedRows()
    if (options.sqlIn) {
      if (columnIndexes.length !== 1) return
      const col = columnIndexes[0]!
      const values = rowIndexes.map(row => sqlLiteral(copyRows.get(row)?.[col]))
      const literals = values.filter((value): value is string => value !== null)
      if (literals.length !== values.length) {
        setCopyStatus('SQL IN copy needs full scalar values')
        services.notify('SQL IN copy is unavailable for truncated or binary preview cells', 'error')
        return
      }
      copyText(`(${literals.join(', ')})`)
      copyBuffer.current = null
      return
    }
    const value = selectionToTsvFromMap(copyRows, target, Math.max(rowCount, loadedEnd), source.columns, options.headers)
    copyText(value)
    copyBuffer.current = null
  }

  const handleKeyDown = (event: TargetedKeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.matches('input, textarea, select, button')) return
    const command = event.metaKey || event.ctrlKey
    if (command && event.key.toLowerCase() === 'a') {
      event.preventDefault()
      applySelection(selectAllLoaded(selection, rows.keys()))
      return
    }
    if (command && event.key.toLowerCase() === 'c') {
      event.preventDefault()
      void copySelection()
      return
    }
    if (recordOpen && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && activeRow !== null) {
      event.preventDefault()
      const nextRow = Math.max(0, Math.min(rowCount - 1, activeRow + (event.key === 'ArrowUp' ? -1 : 1)))
      applySelection(selectCell(createSelection(), nextRow, activeCol))
      void requestPage(Math.floor(nextRow / LIMITS.pageRows))
      return
    }
    const movement: Record<string, [number, number]> = {
      ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1]
    }
    const delta = movement[event.key]
    if (!delta || !source.columns.length) return
    event.preventDefault()
    const base = selection.focus ?? { row: selection.rowFocus ?? 0, col: 0 }
    const nextRow = Math.max(0, Math.min(Math.max(0, rowCount - 1), base.row + delta[0]))
    const nextCol = Math.max(0, Math.min(source.columns.length - 1, base.col + delta[1]))
    applySelection(selectCell(selection, nextRow, nextCol, event.shiftKey))
    void requestPage(Math.floor(nextRow / LIMITS.pageRows))
  }

  const openContextMenu = (event: TargetedMouseEvent<HTMLDivElement>, row: number, col: number) => {
    event.preventDefault()
    if (!isCellSelected(selection, row, col, Math.max(rowCount, loadedEnd), source.columns.length)) applySelection(selectCell(createSelection(), row, col))
    setContextMenu({ x: event.clientX, y: event.clientY, row, col })
  }

  const filterInput = (column: number, value: string) => {
    const draft = reduceFilterDraft(draftRef.current, { type: 'column-input', column, value })
    draftRef.current = draft
    setDraftState(draft)
    const oldTimer = columnTimers.current.get(column)
    if (oldTimer !== undefined) window.clearTimeout(oldTimer)
    columnTimers.current.set(column, window.setTimeout(() => {
      const next = reduceFilterDraft(draftRef.current, { type: 'commit-column', column })
      draftRef.current = next
      setDraftState(next)
      props.onFilterChange(next.filter)
      columnTimers.current.delete(column)
    }, 300))
  }

  const searchInput = (value: string) => {
    const draft = reduceFilterDraft(draftRef.current, { type: 'search-input', value })
    draftRef.current = draft
    setDraftState(draft)
    if (searchTimer.current !== undefined) window.clearTimeout(searchTimer.current)
    searchTimer.current = window.setTimeout(() => {
      const next = reduceFilterDraft(draftRef.current, { type: 'commit-search' })
      draftRef.current = next
      setDraftState(next)
      props.onFilterChange(next.filter)
      searchTimer.current = undefined
    }, 300)
  }

  const resizeColumn = (column: number, event: TargetedMouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startWidth = widths[column] ?? 120
    const initialWidths = widths.length ? widths : source.columns.map(() => 120)
    const move = (pointer: MouseEvent) => {
      const next = [...initialWidths]
      next[column] = Math.max(56, Math.min(720, startWidth + pointer.clientX - startX))
      setWidthData({ source, widths: next })
    }
    const done = () => {
      window.removeEventListener('mousemove', move)
      window.removeEventListener('mouseup', done)
    }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', done, { once: true })
  }

  const fitColumn = (column: number) => {
    const sample = [...rows.entries()].sort(([a], [b]) => a - b).slice(0, 100).map(([, row]) => row)
    const measured = estimateColumnWidths(source.columns, sample, 56, 720)
    const next = widths.length ? [...widths] : source.columns.map(() => 120)
    next[column] = measured[column] ?? 120
    setWidthData({ source, widths: next })
  }

  const rowValues = activeRow === null ? undefined : rows.get(activeRow)
  const selectedColumnIndexesForStatus = selectedColumnIndexes(selection, source.columns.length)
  const selectionRowCount = selectedRows(selection, Math.max(rowCount, loadedEnd)).length
  const aggregate = useMemo(() => {
    if (!rows.size) return null
    if (!selectionRowCount || !selectedColumnIndexesForStatus.length) return null
    return aggregateSelectionFromMap(rows, selection, Math.max(rowCount, loadedEnd), source.columns.length)
  // The page map is replaced on each load. Keep the aggregate tied to its revision.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadedRevision, selection, selectionRowCount, selectedColumnIndexesForStatus.length, source])
  const formattedAggregate = aggregate
    ? formatAggregateValues(aggregate, selectedColumnIndexesForStatus.map(index => source.columns[index]?.type ?? ''))
    : null
  const valueDisplay = wholeValue?.value ?? ''
  let prettyValue = valueDisplay
  if (wholeValue?.kind === 'text') {
    try { prettyValue = JSON.stringify(JSON.parse(valueDisplay), null, 2) } catch { /* preserve ordinary text */ }
  }

  return <div class="dbx-grid" ref={rootRef} onKeyDown={handleKeyDown} onCopy={(event: TargetedClipboardEvent<HTMLDivElement>) => {
    const rowIndexes = selectedRows(selection, Math.max(rowCount, loadedEnd))
    if (!rowIndexes.length || !selectedColumnIndexesForStatus.length) return
    event.preventDefault()
    const staged = copyBuffer.current?.source === source && copyBuffer.current.selection === selection ? copyBuffer.current.rows : null
    if (!staged && missingPagesFor(selection).length) {
      copySelection()
      return
    }
    const copyRows = staged ?? cache.getLoadedRows()
    const value = selectionToTsvFromMap(copyRows, selection, Math.max(rowCount, loadedEnd), source.columns)
    event.clipboardData?.setData('text/plain', value)
  }}>
    <div class="dbx-grid-toolbar">
      <label class="dbx-grid-search"><span>Search</span><input value={draftState.draftSearch} placeholder="Search all columns" onInput={event => searchInput(event.currentTarget.value)} /></label>
      <button type="button" aria-pressed={valueOpen} onClick={() => setValueOpen(open => !open)}>Value</button>
      <button type="button" aria-pressed={recordOpen} onClick={() => setRecordOpen(open => !open)}>Record</button>
      <details class="dbx-export-menu">
        <summary aria-disabled={!props.onExport}>Export</summary>
        <div class="dbx-export-options">
          {(['csv', 'json', 'sql', 'markdown'] as const).map(format => <button key={format} type="button" disabled={!props.onExport} onClick={() => {
            props.onExport?.(format)
            const menu = rootRef.current?.querySelector('details.dbx-export-menu') as HTMLDetailsElement | null
            if (menu) menu.open = false
          }}>{format === 'sql' ? 'SQL INSERT' : format.toUpperCase()}</button>)}
        </div>
      </details>
      {props.toolbar}
      <span class="dbx-grid-row-count">{pageState.total === null
        ? pageState.hasMore ? `${loadedEnd}+ rows` : formatRowCount(loadedEnd)
        : formatRowCount(pageState.total)}</span>
    </div>
    {pageState.error && <div class="dbx-grid-error" role="alert">{pageState.error}<button type="button" onClick={() => void requestPage(Math.floor(startRow / LIMITS.pageRows))}>Retry</button></div>}
    <div class="dbx-grid-body-row">
      <div class="dbx-grid-scroll" ref={scrollRef} tabIndex={0} onScroll={event => {
        const element = event.currentTarget
        setViewport({ top: element.scrollTop, height: element.clientHeight || 480 })
        setContextMenu(null)
      }} onMouseUp={() => { dragSelection.current = false }} onClick={() => setContextMenu(null)}>
        <table class="dbx-grid-table" style={{ width: widths.length ? `${48 + widths.reduce((total, width) => total + width, 0)}px` : '100%' }}>
          <colgroup>
            <col style={{ width: '48px' }} />
            {source.columns.map((column, index) => <col key={`${column.name}-${index}`} style={{ width: widths[index] ? `${widths[index]}px` : '160px' }} />)}
          </colgroup>
          <thead>
            <tr>
              <th class="dbx-grid-gutter" aria-label="Row number">#</th>
              {source.columns.map((column, index) => <th key={`${column.name}-${index}`}>
                <button type="button" class="dbx-grid-sort" onClick={event => props.onSortChange(cycleSort(props.sort, index, event.shiftKey))}>
                  <span>{column.name}</span>
                  <span class="dbx-grid-sort-mark">{props.sort.find(item => item.column === index)?.dir === 'asc' ? '↑' : props.sort.find(item => item.column === index)?.dir === 'desc' ? '↓' : ''}</span>
                </button>
                <button type="button" class="dbx-grid-resize" aria-label={`Resize ${column.name}`} onMouseDown={event => resizeColumn(index, event)} onDblClick={() => fitColumn(index)} />
              </th>)}
            </tr>
            <tr class="dbx-grid-filter-row">
              <th class="dbx-grid-gutter" />
              {source.columns.map((column, index) => <th key={`filter-${column.name}-${index}`}>
                <input aria-label={`Filter ${column.name}`} value={draftState.draftColumns[index] ?? ''} title="=x  !=x  >x  >=x  <x  <=x  null  !null; otherwise contains" placeholder="Filter" onInput={event => filterInput(index, event.currentTarget.value)} />
              </th>)}
            </tr>
          </thead>
          <tbody>
            {startRow > 0 && <tr class="dbx-grid-spacer" aria-hidden="true"><td colSpan={source.columns.length + 1} style={{ height: `${startRow * rowHeight}px` }} /></tr>}
            {Array.from({ length: Math.max(0, endRow - startRow) }, (_, visibleIndex) => {
              const rowIndex = startRow + visibleIndex
              const row = rows.get(rowIndex)
      const rowSelected = isRowSelected(selection, rowIndex, Math.max(rowCount, loadedEnd))
              return <tr key={rowIndex} style={{ height: `${rowHeight}px` }} class={rowSelected ? 'is-row-selected' : undefined}>
                <th class="dbx-grid-gutter" scope="row" onClick={event => applySelection(selectRow(selection, rowIndex, event.shiftKey))}>{rowIndex + 1}</th>
                {source.columns.map((column, colIndex) => {
                  const cell = row?.[colIndex]
                  const selected = isCellSelected(selection, rowIndex, colIndex, Math.max(rowCount, loadedEnd), source.columns.length)
                  const content = row ? displayCell(cell ?? null) : '…'
                  return <td key={`${column.name}-${colIndex}`} class={`${cellClass(cell, numericColumn.test(column.type))}${selected ? ' is-selected' : ''}`} aria-selected={selected} title={content} onPointerDown={event => {
                    if (event.button !== 0) return
                    event.preventDefault()
                    dragSelection.current = true
                    applySelection(selectCell(selection, rowIndex, colIndex, event.shiftKey))
                    scrollRef.current?.focus()
                  }} onMouseEnter={() => {
                    if (dragSelection.current) applySelection(selectCell(selection, rowIndex, colIndex, true))
                  }} onContextMenu={event => openContextMenu(event, rowIndex, colIndex)}>{content}</td>
                })}
              </tr>
            })}
            {endRow < rowCount && <tr class="dbx-grid-spacer" aria-hidden="true"><td colSpan={source.columns.length + 1} style={{ height: `${(rowCount - endRow) * rowHeight}px` }} /></tr>}
            {rowCount === 0 && !pageState.error && <tr><td colSpan={source.columns.length + 1} class="dbx-grid-empty">No rows</td></tr>}
          </tbody>
        </table>
      </div>
      {valueOpen && <aside class="dbx-value-panel">
        <div class="dbx-panel-heading"><strong>Cell value</strong><button type="button" onClick={() => setValueOpen(false)}>×</button></div>
        <div class="dbx-value-caption">{activeRow === null ? 'Select a cell' : `${source.columns[activeCol]?.name ?? ''} · row ${activeRow + 1}`}</div>
        {valueError && <div role="alert" class="dbx-grid-error">{valueError}</div>}
        <pre>{wholeValue?.kind === 'hex' ? (wholeValue.value ?? '').replace(/.{2}/g, '$& ').trim() : prettyValue}</pre>
        <button type="button" disabled={!wholeValue || wholeValue.value === null} onClick={() => copyText(wholeValue?.value ?? '')}>Copy value</button>
      </aside>}
    </div>
    <div class="dbx-grid-status">
      <span>{aggregate ? `Count ${aggregate.count}${aggregate.partial ? ` (${aggregate.loadedCount} loaded)` : ''}${aggregate.numericCount ? ` · Sum ${formattedAggregate?.sum} · Avg ${formattedAggregate?.average} · Min ${formattedAggregate?.min} · Max ${formattedAggregate?.max}${aggregate.partial ? ' (loaded cells)' : ''}` : ''}` : 'Select cells to aggregate'}</span>
      <span>{copyStatus}</span>
    </div>
    {recordOpen && <section class="dbx-record-view">
      <div class="dbx-panel-heading"><strong>Record view {activeRow === null ? '' : `· row ${activeRow + 1}`}</strong>
        <div><button type="button" disabled={activeRow === null || activeRow <= 0} onClick={() => {
          const next = Math.max(0, (activeRow ?? 0) - 1); applySelection(selectCell(createSelection(), next, activeCol)); void requestPage(Math.floor(next / LIMITS.pageRows))
        }}>Previous</button><button type="button" disabled={activeRow === null || activeRow >= rowCount - 1} onClick={() => {
          const next = Math.min(rowCount - 1, (activeRow ?? 0) + 1); applySelection(selectCell(createSelection(), next, activeCol)); void requestPage(Math.floor(next / LIMITS.pageRows))
        }}>Next</button></div>
      </div>
      {!rowValues && activeRow !== null && <p>Loading record…</p>}
      {rowValues && <dl>{source.columns.map((column, index) => <div key={`${column.name}-${index}`}><dt>{column.name}</dt><dd>{displayCell(rowValues[index] ?? null)}</dd></div>)}</dl>}
    </section>}
    {contextMenu && <div class="dbx-grid-context-menu" style={{ left: `${contextMenu.x}px`, top: `${contextMenu.y}px` }} role="menu" onMouseDown={event => event.stopPropagation()}>
      <button type="button" role="menuitem" onClick={() => { void copySelection(); setContextMenu(null) }}>Copy</button>
      <button type="button" role="menuitem" onClick={() => { void copySelection({ headers: true }); setContextMenu(null) }}>Copy with column names</button>
      <button type="button" role="menuitem" onClick={() => { void copySelection({ rowsOnly: true }); setContextMenu(null) }}>Copy row(s)</button>
      {selectedColumnIndexesForStatus.length === 1 && <button type="button" role="menuitem" onClick={() => { void copySelection({ sqlIn: true }); setContextMenu(null) }}>Copy as SQL IN list</button>}
    </div>}
  </div>
}
