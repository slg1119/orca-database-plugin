import type { Cell, RawValue } from './model.ts'
import { LIMITS } from './protocol.ts'

const hexBytes = Array.from({ length: 256 }, (_, byte) => byte.toString(16).padStart(2, '0'))

function toHex(bytes: Uint8Array): string {
  const blocks: string[] = []
  for (let start = 0; start < bytes.length; start += 4096) {
    const end = Math.min(start + 4096, bytes.length)
    const block = new Array<string>(end - start)
    for (let i = start; i < end; i++) block[i - start] = hexBytes[bytes[i]!]!
    blocks.push(block.join(''))
  }
  return blocks.join('')
}

export function formatValueText(value: RawValue): string {
  if (value === null) return ''
  if (value instanceof Uint8Array) return toHex(value)
  return String(value)
}

export function toCell(value: RawValue): Cell {
  if (typeof value === 'string' && value.length > LIMITS.truncateTextChars) {
    return { t: 'trunc', text: value.slice(0, LIMITS.truncateTextChars), length: value.length }
  }
  if (value instanceof Uint8Array) {
    return { t: 'bin', size: value.length, hex: toHex(value.subarray(0, LIMITS.binaryPreviewBytes)) }
  }
  return value
}

export function displayCell(cell: Cell): string {
  if (cell === null) return 'NULL'
  if (typeof cell !== 'object') return String(cell)
  return cell.t === 'trunc' ? cell.text + '…' : `<binary ${cell.size} bytes>`
}

export function fullValue(value: RawValue, maxChars = 900_000): { value: string | null; kind: 'text' | 'hex' } {
  const limit = Math.max(0, maxChars)
  if (value === null) return { value: null, kind: 'text' }
  if (value instanceof Uint8Array) {
    return { value: toHex(value.subarray(0, Math.floor(limit / 2))), kind: 'hex' }
  }
  return { value: String(value).slice(0, limit), kind: 'text' }
}

export function toTsv(rows: RawValue[][], header?: string[]): string {
  const quote = (text: string) => /[\t\r\n"]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text
  const lines = rows.map(row => row.map(value => quote(formatValueText(value))).join('\t'))
  if (header) lines.unshift(header.map(quote).join('\t'))
  return lines.join('\n')
}
