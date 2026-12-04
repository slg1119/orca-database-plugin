import type { Cell, Column, FilterSpec, RawValue, SortSpec } from '../shared/model.ts'
import { matchesFilter, parseColumnFilter } from '../shared/filters.ts'
import { formatValueText, fullValue, toCell } from '../shared/format.ts'
import { appError, LIMITS } from '../shared/protocol.ts'

export type ResultMeta = { truncated: boolean; sourceSql?: string; sourceTable?: { schema: string; table: string } }

type StoredResult = {
  columns: Column[]
  rows: RawValue[][]
  meta: ResultMeta
  bytes: number
  orders: Map<string, number[]>
}

type PageQuery = { offset: number; limit: number; sort?: SortSpec; filter?: FilterSpec }
const maxCachedOrders = 8

function compareValues(a: RawValue, b: RawValue): number {
  if (a === b) return 0
  if (a === null) return 1
  if (b === null) return -1
  const left = formatValueText(a)
  const right = formatValueText(b)
  const x = left.trim() ? Number(left) : NaN
  const y = right.trim() ? Number(right) : NaN
  if (Number.isFinite(x) && Number.isFinite(y)) return x < y ? -1 : x > y ? 1 : 0
  return left < right ? -1 : left > right ? 1 : 0
}

function estimateBytes(rows: RawValue[][]): number {
  let total = 0
  for (const row of rows) {
    for (const value of row) {
      total += 16
      if (typeof value === 'string') total += value.length * 2
      else if (value instanceof Uint8Array) total += value.length
    }
  }
  return total
}

function orderedIndexes(result: StoredResult, sort: SortSpec = [], filter: FilterSpec = {}): number[] {
  const key = JSON.stringify([sort, filter])
  const cached = result.orders.get(key)
  if (cached) {
    result.orders.delete(key)
    result.orders.set(key, cached)
    return cached
  }

  const filters = Object.entries(filter.columns ?? {}).flatMap(([column, text]) => {
    const parsed = parseColumnFilter(text)
    return parsed ? [{ column: Number(column), filter: parsed }] : []
  })
  const search = filter.search?.toLowerCase()
  const order: number[] = []
  for (const [index, row] of result.rows.entries()) {
    if (!filters.every(entry => matchesFilter(row[entry.column] ?? null, entry.filter))) continue
    if (search && !row.some(value => formatValueText(value).toLowerCase().includes(search))) continue
    order.push(index)
  }

  if (sort.length) {
    order.sort((a, b) => {
      const left = result.rows[a]!
      const right = result.rows[b]!
      for (const { column, dir } of sort) {
        const comparison = compareValues(left[column] ?? null, right[column] ?? null)
        if (comparison) return dir === 'asc' ? comparison : -comparison
      }
      return a - b
    })
  }
  result.orders.set(key, order)
  // Filter boxes can generate a new index on every keystroke; retain recent orders only.
  if (result.orders.size > maxCachedOrders) result.orders.delete(result.orders.keys().next().value!)
  return order
}

function boundedCellValue(value: RawValue): { value: string | null; kind: 'text' | 'hex' } {
  const answer = fullValue(value)
  if (answer.value === null || Buffer.byteLength(JSON.stringify(answer)) <= LIMITS.answerBudgetBytes) return answer

  // The character limit alone cannot bound UTF-8 or JSON-escaped text.
  const text = answer.value
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    const candidate = { ...answer, value: text.slice(0, mid) }
    if (Buffer.byteLength(JSON.stringify(candidate)) <= LIMITS.answerBudgetBytes) low = mid
    else high = mid - 1
  }
  if (/[\uD800-\uDBFF]$/.test(text.slice(0, low))) low--
  return { ...answer, value: text.slice(0, low) }
}

export class ResultStore {
  private readonly results = new Map<string, StoredResult>()
  private readonly maxResults: number
  private readonly maxBytes: number
  private nextId = 1
  private bytes = 0

  constructor(options?: { maxResults?: number; maxBytes?: number }) {
    this.maxResults = options?.maxResults ?? 20
    this.maxBytes = options?.maxBytes ?? 512 * 1024 * 1024
  }

  add(columns: Column[], rows: RawValue[][], meta: ResultMeta): string {
    const id = `r-${this.nextId++}`
    const bytes = estimateBytes(rows)
    this.results.set(id, { columns, rows, meta, bytes, orders: new Map() })
    this.bytes += bytes
    while (this.results.size && (this.results.size > this.maxResults || this.bytes > this.maxBytes)) {
      this.release(this.results.keys().next().value!)
    }
    return id
  }

  has(resultId: string): boolean {
    return this.results.has(resultId)
  }

  private get(resultId: string): StoredResult {
    const result = this.results.get(resultId)
    if (!result) throw appError('stale', `Result ${resultId} is no longer available`)
    this.results.delete(resultId)
    this.results.set(resultId, result)
    return result
  }

  columns(resultId: string): Column[] {
    return this.get(resultId).columns
  }

  meta(resultId: string): ResultMeta {
    return this.get(resultId).meta
  }

  page(resultId: string, query: PageQuery): { rows: Cell[][]; totalRows: number; filteredRows: number } {
    const result = this.get(resultId)
    const { offset, limit, sort, filter } = query
    if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 0) {
      throw appError('invalid', 'Page offset and limit must be non-negative integers')
    }
    const order = orderedIndexes(result, sort, filter)
    const rows: Cell[][] = []
    const answer = { rows, totalRows: result.rows.length, filteredRows: order.length }
    let bytes = Buffer.byteLength(JSON.stringify(answer))
    for (let i = offset; i < Math.min(offset + limit, order.length); i++) {
      const row = result.rows[order[i]!]!.map(toCell)
      const rowBytes = Buffer.byteLength(JSON.stringify(row)) + (rows.length ? 1 : 0)
      if (rows.length && bytes + rowBytes > LIMITS.answerBudgetBytes) break
      rows.push(row)
      bytes += rowBytes
    }
    return answer
  }

  cell(resultId: string, row: number, col: number, sort?: SortSpec, filter?: FilterSpec): { value: string | null; kind: 'text' | 'hex' } {
    const result = this.get(resultId)
    const order = orderedIndexes(result, sort, filter)
    const sourceRow = Number.isInteger(row) && row >= 0 ? result.rows[order[row]!] : undefined
    if (!sourceRow || !Number.isInteger(col) || col < 0 || col >= sourceRow.length) {
      throw appError('invalid', 'Cell index is out of range')
    }
    return boundedCellValue(sourceRow[col]!)
  }

  rows(resultId: string, sort?: SortSpec, filter?: FilterSpec): Iterable<RawValue[]> {
    const result = this.get(resultId)
    const order = orderedIndexes(result, sort, filter)
    return {
      *[Symbol.iterator]() {
        for (const index of order) yield result.rows[index]!
      }
    }
  }

  release(resultId: string): void {
    const result = this.results.get(resultId)
    if (!result) return
    this.bytes -= result.bytes
    this.results.delete(resultId)
  }
}
