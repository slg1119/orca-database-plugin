import type { Cell, Column } from '../../shared/model.ts'
import { displayCell } from '../../shared/format.ts'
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
    const request = source.load(offset, this.pageSize).then(page => {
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

export type GridPoint = { row: number; col: number }
export type GridSelection = {
  anchor: GridPoint | null
  focus: GridPoint | null
  rowAnchor: number | null
  rowFocus: number | null
  allLoaded: boolean
}

export function createSelection(): GridSelection {
  return { anchor: null, focus: null, rowAnchor: null, rowFocus: null, allLoaded: false }
}

export function selectCell(selection: GridSelection, row: number, col: number, extend = false): GridSelection {
  const point = { row, col }
  return {
    anchor: extend && selection.anchor ? selection.anchor : point,
    focus: point,
    rowAnchor: null,
    rowFocus: null,
    allLoaded: false
  }
}

export function selectRow(selection: GridSelection, row: number, extend = false): GridSelection {
  return {
    anchor: null,
    focus: null,
    rowAnchor: extend && selection.rowAnchor !== null ? selection.rowAnchor : row,
    rowFocus: row,
    allLoaded: false
  }
}

export function selectAllLoaded(_selection = createSelection()): GridSelection {
  return { anchor: null, focus: null, rowAnchor: null, rowFocus: null, allLoaded: true }
}

export function selectedRows(selection: GridSelection, rowCount: number): number[] {
  if (selection.allLoaded) return Array.from({ length: Math.max(0, rowCount) }, (_, index) => index)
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
    for (let row = 0; row < rowCount; row++) for (let col = 0; col < columnCount; col++) cells.push({ row, col })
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

function quoteTsv(value: string): string {
  return /[\t\r\n"]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

export function selectionToTsv(rows: Cell[][], selection: GridSelection, columns: Column[], includeColumnNames = false): string {
  const cells = selectedCells(selection, rows.length, columns.length)
  if (!cells.length) return ''
  const byRow = new Map<number, Set<number>>()
  for (const cell of cells) {
    const row = byRow.get(cell.row) ?? new Set<number>()
    row.add(cell.col)
    byRow.set(cell.row, row)
  }
  const selectedColumns = [...new Set(cells.map(cell => cell.col))].sort((a, b) => a - b)
  const lines: string[] = []
  if (includeColumnNames) lines.push(selectedColumns.map(col => quoteTsv(columns[col]?.name ?? '')).join('\t'))
  for (const [rowIndex, columnIndexes] of byRow) {
    const values = selectedColumns.filter(col => columnIndexes.has(col)).map(col => quoteTsv(displayCell(rows[rowIndex]?.[col] ?? null)))
    lines.push(values.join('\t'))
  }
  return lines.join('\n')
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

export type SelectionAggregate = { count: number; numericCount: number; sum?: string; average?: string; min?: string; max?: string }

export function aggregateSelection(rows: Cell[][], selection: GridSelection): SelectionAggregate {
  const cells = selectedCells(selection, rows.length, rows.reduce((max, row) => Math.max(max, row.length), 0))
  const numbers = cells.flatMap(({ row, col }) => {
    const decimal = parseDecimal(rows[row]?.[col] ?? null)
    return decimal ? [decimal] : []
  })
  const result: SelectionAggregate = { count: cells.length, numericCount: numbers.length }
  if (!numbers.length) return result
  const scale = Math.max(...numbers.map(number => number.scale))
  const values = numbers.map(number => align(number, scale))
  const sum = values.reduce((total, value) => total + value, 0n)
  const min = values.reduce((a, b) => a < b ? a : b)
  const max = values.reduce((a, b) => a > b ? a : b)
  const averageScale = Math.max(scale, 12)
  const scaledTotal = sum * 10n ** BigInt(averageScale - scale)
  const divisor = BigInt(values.length)
  const quotient = scaledTotal / divisor
  const remainder = scaledTotal % divisor
  const roundedAverage = quotient + (remainder === 0n ? 0n : (remainder < 0n ? -remainder : remainder) * 2n >= divisor ? (scaledTotal < 0n ? -1n : 1n) : 0n)
  result.sum = decimalText(sum, scale)
  result.average = decimalText(roundedAverage, averageScale)
  result.min = decimalText(min, scale)
  result.max = decimalText(max, scale)
  return result
}

export function cycleSort(sort: GridSortState, column: number, shift = false): GridSortState {
  const existing = sort.find(item => item.column === column)
  const nextDir = existing?.dir === 'asc' ? 'desc' : existing?.dir === 'desc' ? null : 'asc'
  const remaining = sort.filter(item => item.column !== column)
  if (shift) return nextDir ? [...remaining, { column, dir: nextDir }] : remaining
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
