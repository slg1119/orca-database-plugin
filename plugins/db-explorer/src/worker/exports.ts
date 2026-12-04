import type { Column, RawValue } from '../shared/model.ts'
import type { ExportFormat } from '../shared/protocol.ts'
import { formatValueText } from '../shared/format.ts'
import { appError, LIMITS } from '../shared/protocol.ts'

export type ExportOptions = {
  format: ExportFormat
  tableName?: string
  quoteIdent: (name: string) => string
  maxRows?: number
  maxBytes?: number
}

type Formatter = {
  header: string
  footer: string
  empty: string
  row: (row: RawValue[], index: number) => string
}

function csvField(text: string): string {
  return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text
}

function markdownField(text: string): string {
  return text.replaceAll('\\', '\\\\').replaceAll('|', '\\|').replace(/\r\n|\r|\n/g, '<br>')
}

function jsonNames(columns: Column[]): string[] {
  const reserved = new Set(columns.map(column => column.name))
  const used = new Set<string>()
  const suffixes = new Map<string, number>()
  return columns.map(({ name }) => {
    if (!used.has(name)) {
      used.add(name)
      return name
    }
    let suffix = suffixes.get(name) ?? 2
    while (reserved.has(`${name}_${suffix}`) || used.has(`${name}_${suffix}`)) suffix++
    suffixes.set(name, suffix + 1)
    const unique = `${name}_${suffix}`
    used.add(unique)
    return unique
  })
}

const numericType = /^(?:int(?:eger|[248])?|tinyint|mediumint|bigint|smallint|numeric|decimal|number|float[48]?|double|real|binary_float|binary_double)\b/i
const numericLiteral = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i

function sqlValue(value: RawValue, numeric: boolean): string {
  if (value === null) return 'NULL'
  if (value instanceof Uint8Array) return "X'" + formatValueText(value) + "'"
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE'
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  const text = String(value)
  if (numeric && numericLiteral.test(text)) return text
  return "'" + text.replaceAll("'", "''") + "'"
}

function formatter(columns: Column[], options: ExportOptions): Formatter {
  const names = columns.map(column => column.name)
  switch (options.format) {
    case 'csv': {
      const line = (fields: string[]) => fields.map(csvField).join(',') + '\r\n'
      const header = line(names)
      return { header, footer: '', empty: header, row: row => line(row.map(formatValueText)) }
    }
    case 'json': {
      const keys = jsonNames(columns)
      return {
        header: '[\n', footer: '\n]\n', empty: '[]\n',
        row: (row, index) => {
          const object = Object.fromEntries(keys.map((name, i) => {
            const value = row[i] ?? null
            return [name, value instanceof Uint8Array ? formatValueText(value) : value]
          }))
          const text = JSON.stringify(object, null, 2).split('\n').map(line => '  ' + line).join('\n')
          return (index ? ',\n' : '') + text
        }
      }
    }
    case 'sql': {
      const table = options.quoteIdent(options.tableName ?? 'result')
      const identifiers = names.map(name => options.quoteIdent(name)).join(', ')
      const prefix = `INSERT INTO ${table} (${identifiers}) VALUES (`
      const numeric = columns.map(column => numericType.test(column.type.trim()))
      return {
        header: '', footer: '', empty: '',
        row: row => prefix + row.map((value, i) => sqlValue(value, numeric[i] ?? false)).join(', ') + ');\n'
      }
    }
    case 'markdown': {
      const line = (fields: string[]) => '| ' + fields.map(markdownField).join(' | ') + ' |\n'
      const header = line(names) + line(names.map(() => '---'))
      return { header, footer: '', empty: header, row: row => line(row.map(formatValueText)) }
    }
  }
}

export type ExportBuild = { text: string; rows: number; truncated: boolean }

function exportBuilder(columns: Column[], options: ExportOptions): {
  append(row: RawValue[]): boolean
  finish(): ExportBuild
} {
  const maxRows = options.maxRows ?? LIMITS.exportMaxRows
  const maxBytes = options.maxBytes ?? LIMITS.exportMaxBytes
  const format = formatter(columns, options)
  const tooLargeEmpty = Buffer.byteLength(format.empty) > maxBytes
  const parts = [format.header]
  let bytes = Buffer.byteLength(format.header) + Buffer.byteLength(format.footer)
  let count = 0
  let truncated = tooLargeEmpty
  let stopped = tooLargeEmpty

  return {
    append(row) {
      if (stopped) return false
      if (count >= maxRows) {
        truncated = true
        stopped = true
        return false
      }
      // This lower bound avoids constructing enormous hex/escaped strings that cannot fit.
      let minimumBytes = 0
      for (const value of row) {
        if (typeof value === 'string') minimumBytes += value.length
        else if (value instanceof Uint8Array) minimumBytes += value.length * 2
      }
      if (bytes + minimumBytes > maxBytes) {
        truncated = true
        stopped = true
        return false
      }
      const text = format.row(row, count)
      const size = Buffer.byteLength(text)
      if (bytes + size > maxBytes) {
        truncated = true
        stopped = true
        return false
      }
      parts.push(text)
      bytes += size
      count++
      return true
    },
    finish() {
      const text = tooLargeEmpty ? '' : count ? parts.join('') + format.footer : format.empty
      return { text, rows: count, truncated }
    }
  }
}

export function buildExport(columns: Column[], rows: Iterable<RawValue[]>, options: ExportOptions): ExportBuild {
  const builder = exportBuilder(columns, options)
  for (const row of rows) {
    if (!builder.append(row)) break
  }
  return builder.finish()
}

export async function buildExportAsync(
  columns: Column[], rows: AsyncIterable<RawValue[]>, options: ExportOptions
): Promise<ExportBuild> {
  const builder = exportBuilder(columns, options)
  for await (const row of rows) {
    if (!builder.append(row)) break
  }
  return builder.finish()
}

function characterBytes(point: number, jsonEncoded: boolean): number {
  if (jsonEncoded) {
    switch (point) {
      case 0x22: case 0x5c: case 8: case 9: case 10: case 12: case 13: return 2
    }
    if (point < 0x20 || (point >= 0xd800 && point <= 0xdfff)) return 6
  }
  return point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4
}

function splitText(text: string, maxChunkBytes: number, jsonEncoded: boolean): string[] {
  if (!Number.isSafeInteger(maxChunkBytes) || maxChunkBytes <= 0) {
    throw appError('invalid', 'Chunk size must be a positive integer')
  }
  const chunks: string[] = []
  let start = 0
  let end = 0
  let bytes = 0
  for (const char of text) {
    const point = char.codePointAt(0)!
    const size = characterBytes(point, jsonEncoded)
    if (size > maxChunkBytes) throw appError('too_large', 'Chunk size cannot fit a Unicode character')
    if (bytes + size > maxChunkBytes) {
      chunks.push(text.slice(start, end))
      start = end
      bytes = 0
    }
    end += char.length
    bytes += size
  }
  if (bytes) chunks.push(text.slice(start))
  return chunks
}

export function chunkText(text: string, maxChunkBytes: number = LIMITS.answerBudgetBytes): string[] {
  return splitText(text, maxChunkBytes, false)
}

export type ExportClock = {
  setTimeout(callback: () => void, delayMs: number): unknown
  clearTimeout(handle: unknown): void
}

type StoredExport = { chunks: string[]; fetched: Set<number>; timer: unknown }

const exportClock: ExportClock = {
  setTimeout(callback, delayMs) {
    const timer = globalThis.setTimeout(callback, delayMs)
    ;(timer as { unref?: () => void }).unref?.()
    return timer
  },
  clearTimeout(handle) {
    globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>)
  }
}

export class ExportStore {
  private readonly exports = new Map<string, StoredExport>()
  private nextId = 1
  private readonly clock: ExportClock

  constructor(options: { clock?: ExportClock } = {}) {
    this.clock = options.clock ?? exportClock
  }

  put(text: string, _info: { rows: number; truncated: boolean }): { exportId: string; bytes: number; chunks: number } {
    const exportId = `e-${this.nextId++}`
    // Orca transports the chunk as a JSON object, including string escapes.
    const responseOverhead = Buffer.byteLength(JSON.stringify({ data: '' }))
    const chunks = splitText(text, LIMITS.answerBudgetBytes - responseOverhead, true)
    if (chunks.length) {
      while (this.exports.size >= 3) {
        const oldest = this.exports.keys().next().value
        if (oldest === undefined) break
        this.drop(oldest)
      }
      const timer = this.clock.setTimeout(() => this.exports.delete(exportId), 10 * 60_000)
      this.exports.set(exportId, { chunks, fetched: new Set(), timer })
    }
    return { exportId, bytes: Buffer.byteLength(text), chunks: chunks.length }
  }

  chunk(exportId: string, index: number): string {
    const stored = this.exports.get(exportId)
    if (!stored) throw appError('stale', `Export ${exportId} is no longer available`)
    const chunk = Number.isInteger(index) && index >= 0 ? stored.chunks[index] : undefined
    if (chunk === undefined) throw appError('invalid', 'Export chunk index is out of range')
    stored.fetched.add(index)
    if (stored.fetched.size === stored.chunks.length) this.drop(exportId)
    return chunk
  }

  drop(exportId: string): void {
    const stored = this.exports.get(exportId)
    if (stored) this.clock.clearTimeout(stored.timer)
    this.exports.delete(exportId)
  }
}
