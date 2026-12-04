import type { Cell, Column } from '../../shared/model.ts'
import { displayCell, toTsv } from '../../shared/format.ts'
import { LIMITS } from '../../shared/protocol.ts'
import type { GridFilterState, GridPage, GridSortState, GridSource } from './types.ts'

export class PageCache {
  private source: GridSource
  private readonly pageSize: number
  private readonly maxPages: number
  private readonly pages = new Map<number, GridPage>()
  private readonly pending = new Map<number, Promise<GridPage>>()

  constructor(source: GridSource, pageSize: number = LIMITS.pageRows, maxPages: number = 40) {
    if (!Number.isSafeInteger(pageSize) || pageSize < 1) throw new RangeError('pageSize must be a positive integer')
    if (!Number.isSafeInteger(maxPages) || maxPages < 1) throw new RangeError('maxPages must be a positive integer')
    this.source = source
    this.pageSize = pageSize
    this.maxPages = maxPages
  }

  setSource(source: GridSource): void {
    if (this.source === source) return
    this.source = source
    this.pages.clear()
    this.pending.clear()
  }

  clear(): void {
    this.pages.clear()
    this.pending.clear()
  }

  hasPage(pageIndex: number): boolean {
    return Number.isSafeInteger(pageIndex) && pageIndex >= 0 && this.pages.has(pageIndex)
  }

  getPage(pageIndex: number): Promise<GridPage> {
    if (!Number.isSafeInteger(pageIndex) || pageIndex < 0) return Promise.reject(new RangeError('pageIndex must be a non-negative integer'))
    const cached = this.pages.get(pageIndex)
    if (cached) {
      this.pages.delete(pageIndex)
      this.pages.set(pageIndex, cached)
      return Promise.resolve(cached)
    }
    const inFlight = this.pending.get(pageIndex)
    if (inFlight) return inFlight

    const source = this.source
    const offset = pageIndex * this.pageSize
    const request = this.loadPage(source, offset).then(page => {
      if (this.source === source) {
        this.pages.set(pageIndex, page)
        while (this.pages.size > this.maxPages) this.pages.delete(this.pages.keys().next().value!)
      }
      return page
    }).finally(() => {
      if (this.pending.get(pageIndex) === request) this.pending.delete(pageIndex)
    })
    this.pending.set(pageIndex, request)
    return request
  }

  private async loadPage(source: GridSource, offset: number): Promise<GridPage> {
    const rows: Cell[][] = []
    let total: number | null = null
    let hasMore = false

    while (rows.length < this.pageSize) {
      const requestOffset = offset + rows.length
      const page = await source.load(requestOffset, this.pageSize - rows.length)
      rows.push(...page.rows)
      if (page.total !== null) total = page.total

      hasMore = page.hasMore || (total !== null && offset + rows.length < total)
      if (!page.rows.length) {
        if (hasMore) throw new Error('Grid source returned no rows while more rows are available')
        break
      }
      if (!hasMore || rows.length >= this.pageSize) break
    }

    return { rows, total, hasMore }
  }

  async getRow(rowIndex: number): Promise<Cell[] | undefined> {
    if (!Number.isSafeInteger(rowIndex) || rowIndex < 0) return undefined
    const page = await this.getPage(Math.floor(rowIndex / this.pageSize))
    return page.rows[rowIndex % this.pageSize]
  }

  getLoadedRows(): Map<number, Cell[]> {
    const rows = new Map<number, Cell[]>()
    for (const [pageIndex, page] of this.pages) {
      page.rows.forEach((row, index) => rows.set(pageIndex * this.pageSize + index, row))
    }
    return rows
  }
}

export function missingVisiblePages(
  cache: PageCache,
  startRow: number,
  endRow: number,
  rowCount: number,
  hasMore: boolean,
  overscan: number,
  pageSize = LIMITS.pageRows
): number[] {
  if (rowCount <= 0 || endRow <= startRow) return []

  const pages = new Set<number>()
  const firstPage = Math.floor(Math.max(0, startRow) / pageSize)
  const lastPage = Math.floor(Math.max(startRow, endRow - 1) / pageSize)
  for (let page = firstPage; page <= lastPage; page++) pages.add(page)

  if (hasMore && endRow >= rowCount - overscan) {
    pages.add(Math.floor(Math.max(0, rowCount - 1) / pageSize) + 1)
  }

  return [...pages].filter(page => !cache.hasPage(page))
}

export type GridPoint = { row: number; col: number }
export type GridSelection = {
  anchor: GridPoint | null
  focus: GridPoint | null
  rowAnchor: number | null
  rowFocus: number | null
  allLoaded: boolean
  allLoadedRows: number[] | null
}

export function createSelection(): GridSelection {
  return { anchor: null, focus: null, rowAnchor: null, rowFocus: null, allLoaded: false, allLoadedRows: null }
}

export function selectCell(selection: GridSelection, row: number, col: number, extend = false): GridSelection {
  const point = { row, col }
  return {
    anchor: extend && selection.anchor ? selection.anchor : point,
    focus: point,
    rowAnchor: null,
    rowFocus: null,
    allLoaded: false,
    allLoadedRows: null
  }
}

export function selectRow(selection: GridSelection, row: number, extend = false): GridSelection {
  return {
    anchor: null,
    focus: null,
    rowAnchor: extend && selection.rowAnchor !== null ? selection.rowAnchor : row,
    rowFocus: row,
    allLoaded: false,
    allLoadedRows: null
  }
}

export function selectAllLoaded(_selection = createSelection(), loadedRows?: Iterable<number>): GridSelection {
  return {
    anchor: null,
    focus: null,
    rowAnchor: null,
    rowFocus: null,
    allLoaded: true,
    allLoadedRows: loadedRows ? [...new Set(loadedRows)].sort((a, b) => a - b) : null
  }
}

export function selectedRows(selection: GridSelection, rowCount: number): number[] {
  if (selection.allLoaded) {
    if (selection.allLoadedRows) return selection.allLoadedRows.filter(row => row >= 0 && row < rowCount)
    return Array.from({ length: Math.max(0, rowCount) }, (_, index) => index)
  }
  const start = selection.rowAnchor ?? selection.anchor?.row
  const end = selection.rowFocus ?? selection.focus?.row
  if (start === undefined || start === null || end === undefined || end === null) return []
  const low = Math.max(0, Math.min(start, end))
  const high = Math.min(rowCount - 1, Math.max(start, end))
  return high < low ? [] : Array.from({ length: high - low + 1 }, (_, index) => low + index)
}

export function selectedCells(selection: GridSelection, rowCount: number, columnCount: number): GridPoint[] {
  if (selection.allLoaded) {
    const cells: GridPoint[] = []
    for (const row of selectedRows(selection, rowCount)) for (let col = 0; col < columnCount; col++) cells.push({ row, col })
    return cells
  }
  if (selection.rowAnchor !== null && selection.rowFocus !== null) {
    return selectedRows(selection, rowCount).flatMap(row =>
      Array.from({ length: columnCount }, (_, col) => ({ row, col }))
    )
  }
  if (!selection.anchor || !selection.focus) return []
  const top = Math.max(0, Math.min(selection.anchor.row, selection.focus.row))
  const bottom = Math.min(rowCount - 1, Math.max(selection.anchor.row, selection.focus.row))
  const left = Math.max(0, Math.min(selection.anchor.col, selection.focus.col))
  const right = Math.min(columnCount - 1, Math.max(selection.anchor.col, selection.focus.col))
  const cells: GridPoint[] = []
  for (let row = top; row <= bottom; row++) for (let col = left; col <= right; col++) cells.push({ row, col })
  return cells
}

export function isRowSelected(selection: GridSelection, row: number, rowCount: number): boolean {
  if (selection.allLoaded) return selection.allLoadedRows ? selection.allLoadedRows.includes(row) : row >= 0 && row < rowCount
  const start = selection.rowAnchor ?? selection.anchor?.row
  const end = selection.rowFocus ?? selection.focus?.row
  return start !== undefined && start !== null && end !== undefined && end !== null && row >= Math.min(start, end) && row <= Math.max(start, end)
}

export function isCellSelected(selection: GridSelection, row: number, col: number, rowCount: number, columnCount: number): boolean {
  if (selection.allLoaded || (selection.rowAnchor !== null && selection.rowFocus !== null)) return isRowSelected(selection, row, rowCount) && col >= 0 && col < columnCount
  if (!selection.anchor || !selection.focus) return false
  const top = Math.min(selection.anchor.row, selection.focus.row)
  const bottom = Math.max(selection.anchor.row, selection.focus.row)
  const left = Math.min(selection.anchor.col, selection.focus.col)
  const right = Math.max(selection.anchor.col, selection.focus.col)
  return row >= top && row <= bottom && col >= left && col <= right
}

function selectionColumnIndexes(selection: GridSelection, columnCount: number): number[] {
  const wholeRows = selection.allLoaded || (selection.rowAnchor !== null && selection.rowFocus !== null)
  const left = wholeRows || !selection.anchor || !selection.focus ? 0 : Math.max(0, Math.min(selection.anchor.col, selection.focus.col))
  const right = wholeRows || !selection.anchor || !selection.focus ? columnCount - 1 : Math.min(columnCount - 1, Math.max(selection.anchor.col, selection.focus.col))
  return Array.from({ length: Math.max(0, right - left + 1) }, (_, index) => left + index)
}

function selectionTsv(
  getRow: (index: number) => Cell[] | undefined,
  rowCount: number,
  selection: GridSelection,
  columns: Column[],
  includeColumnNames: boolean
): string {
  const rowIndexes = selectedRows(selection, rowCount)
  if (!rowIndexes.length || !columns.length) return ''
  const selectedColumns = selectionColumnIndexes(selection, columns.length)
  const outputRows: string[][] = []
  for (const rowIndex of rowIndexes) {
    const row = getRow(rowIndex)
    outputRows.push(selectedColumns.map(col => displayCell(row?.[col] ?? null)))
  }
  const header = includeColumnNames ? selectedColumns.map(col => columns[col]?.name ?? '') : undefined
  return toTsv(outputRows, header)
}

export function selectionToTsv(rows: Cell[][], selection: GridSelection, columns: Column[], includeColumnNames = false): string {
  return selectionTsv(index => rows[index], rows.length, selection, columns, includeColumnNames)
}

export function selectionToTsvFromMap(
  rows: ReadonlyMap<number, Cell[]>,
  selection: GridSelection,
  rowCount: number,
  columns: Column[],
  includeColumnNames = false
): string {
  return selectionTsv(index => rows.get(index), rowCount, selection, columns, includeColumnNames)
}

type Decimal = { integer: bigint; scale: number }

function parseDecimal(value: Cell): Decimal | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(String(value).trim())
  if (!match || (!match[2] && !match[3])) return null
  const exponent = Number(match[4] ?? 0)
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 1000) return null
  const fractional = match[3] ?? ''
  let digits = `${match[2] || '0'}${fractional}`.replace(/^0+(?=\d)/, '')
  const sign = match[1] === '-' ? -1n : 1n
  let scale = fractional.length - exponent
  if (scale < 0) {
    digits += '0'.repeat(-scale)
    scale = 0
  }
  return { integer: sign * BigInt(digits || '0'), scale }
}

function align(decimal: Decimal, scale: number): bigint {
  return decimal.integer * 10n ** BigInt(scale - decimal.scale)
}

function decimalText(integer: bigint, scale: number): string {
  const negative = integer < 0n
  let digits = (negative ? -integer : integer).toString().padStart(scale + 1, '0')
  if (scale) {
    digits = `${digits.slice(0, -scale)}.${digits.slice(-scale)}`
    digits = digits.replace(/0+$/, '').replace(/\.$/, '')
  }
  return `${negative ? '-' : ''}${digits || '0'}`
}

export type SelectionAggregate = {
  count: number
  numericCount: number
  scale?: number
  sum?: string
  average?: string
  min?: string
  max?: string
  loadedCount?: number
  partial?: boolean
}

function calculateAggregate(
  getRow: (index: number) => Cell[] | undefined,
  rowCount: number,
  columnCount: number,
  selection: GridSelection,
  availableRows?: ReadonlySet<number>
): SelectionAggregate {
  const rowIndexes = selectedRows(selection, rowCount)
  let columnStart = 0
  let columnEnd = columnCount - 1
  if (!selection.allLoaded && !(selection.rowAnchor !== null && selection.rowFocus !== null) && selection.anchor && selection.focus) {
    columnStart = Math.max(0, Math.min(selection.anchor.col, selection.focus.col))
    columnEnd = Math.min(columnCount - 1, Math.max(selection.anchor.col, selection.focus.col))
  }
  const cellCount = Math.max(0, rowIndexes.length) * Math.max(0, columnEnd - columnStart + 1)
  let loadedCount = 0
  let numericCount = 0
  let scale = 0
  let sum = 0n
  let min: bigint | null = null
  let max: bigint | null = null
  const availableIndexes = availableRows ? [...availableRows].filter(row => row >= 0 && row < rowCount) : rowIndexes
  for (const row of availableIndexes) {
    if (!isRowSelected(selection, row, rowCount)) continue
    for (let col = columnStart; col <= columnEnd; col++) {
      if (!isCellSelected(selection, row, col, rowCount, columnCount)) continue
      loadedCount++
      const decimal = parseDecimal(getRow(row)?.[col] ?? null)
      if (!decimal) continue
      if (decimal.scale > scale) {
        const factor = 10n ** BigInt(decimal.scale - scale)
        sum *= factor
        if (min !== null) min *= factor
        if (max !== null) max *= factor
        scale = decimal.scale
      }
      const value = align(decimal, scale)
      sum += value
      min = min === null || value < min ? value : min
      max = max === null || value > max ? value : max
      numericCount++
    }
  }
  const result: SelectionAggregate = {
    count: cellCount,
    numericCount,
    ...(numericCount ? { scale } : {}),
    ...(availableRows ? { loadedCount, partial: loadedCount < cellCount } : {})
  }
  if (!numericCount || min === null || max === null) return result
  const averageScale = Math.max(scale, 12)
  const scaledTotal = sum * 10n ** BigInt(averageScale - scale)
  const divisor = BigInt(numericCount)
  const quotient = scaledTotal / divisor
  const remainder = scaledTotal % divisor
  const roundedAverage = quotient + (remainder === 0n ? 0n : (remainder < 0n ? -remainder : remainder) * 2n >= divisor ? (scaledTotal < 0n ? -1n : 1n) : 0n)
  result.sum = decimalText(sum, scale)
  result.average = decimalText(roundedAverage, averageScale)
  result.min = decimalText(min, scale)
  result.max = decimalText(max, scale)
  return result
}

export function aggregateSelection(rows: Cell[][], selection: GridSelection, availableRows?: ReadonlySet<number>): SelectionAggregate {
  return calculateAggregate(index => rows[index], rows.length, rows.reduce((max, row) => Math.max(max, row.length), 0), selection, availableRows)
}

export function aggregateSelectionFromMap(
  rows: ReadonlyMap<number, Cell[]>,
  selection: GridSelection,
  rowCount: number,
  columnCount: number
): SelectionAggregate {
  return calculateAggregate(index => rows.get(index), rowCount, columnCount, selection, new Set(rows.keys()))
}

export function cycleSort(sort: GridSortState, column: number, shift = false): GridSortState {
  const index = sort.findIndex(item => item.column === column)
  const existing = index < 0 ? undefined : sort[index]
  const nextDir = existing?.dir === 'asc' ? 'desc' : existing?.dir === 'desc' ? null : 'asc'
  if (shift) {
    if (!nextDir) return sort.filter(item => item.column !== column)
    if (index < 0) return [...sort, { column, dir: nextDir }]
    return sort.map((item, itemIndex) => itemIndex === index ? { column, dir: nextDir } : item)
  }
  const remaining = sort.filter(item => item.column !== column)
  return nextDir ? [{ column, dir: nextDir }] : []
}

export type FilterDraftState = {
  filter: GridFilterState
  draftColumns: Record<number, string>
  draftSearch: string
}

export type FilterDraftAction =
  | { type: 'column-input'; column: number; value: string }
  | { type: 'commit-column'; column: number }
  | { type: 'search-input'; value: string }
  | { type: 'commit-search' }

export function reduceFilterDraft(state: FilterDraftState, action: FilterDraftAction): FilterDraftState {
  if (action.type === 'column-input') return { ...state, draftColumns: { ...state.draftColumns, [action.column]: action.value } }
  if (action.type === 'search-input') return { ...state, draftSearch: action.value }
  if (action.type === 'commit-search') return { ...state, filter: { ...state.filter, search: state.draftSearch } }
  const value = state.draftColumns[action.column] ?? state.filter.columns[action.column] ?? ''
  const columns = { ...state.filter.columns }
  if (value.trim()) columns[action.column] = value
  else delete columns[action.column]
  return { ...state, filter: { ...state.filter, columns } }
}

export function estimateColumnWidths(columns: Column[], rows: Cell[][], min = 72, max = 420): number[] {
  return columns.map((column, col) => {
    const headerLength = column.name.length
    const contentLength = rows.reduce((longest, row) => Math.max(longest, displayCell(row[col] ?? null).length), 0)
    return Math.min(max, Math.max(min, Math.max(headerLength, contentLength) * 8 + 24))
  })
}
