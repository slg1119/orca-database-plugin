import type { ColumnFilter, RawValue } from './model.ts'
import { formatValueText } from './format.ts'

const operators = { '=': 'eq', '!=': 'ne', '>': 'gt', '>=': 'ge', '<': 'lt', '<=': 'le' } as const

export function parseColumnFilter(input: string): ColumnFilter | null {
  const text = input.trim()
  if (!text) return null
  const lower = text.toLowerCase()
  if (lower === 'null') return { op: 'null' }
  if (lower === '!null') return { op: 'notnull' }
  const match = /^(>=|<=|!=|=|>|<)([\s\S]*)$/.exec(text)
  if (match) {
    const value = match[2]!.trim()
    if (value) return { op: operators[match[1] as keyof typeof operators], value }
  }
  return { op: 'contains', value: text }
}

export function matchesFilter(value: RawValue, filter: ColumnFilter): boolean {
  switch (filter.op) {
    case 'null': return value === null
    case 'notnull': return value !== null
  }
  if (value === null) return false
  const text = formatValueText(value)
  if (filter.op === 'contains') return text.toLowerCase().includes(filter.value.toLowerCase())

  const left = text.trim() ? Number(text) : NaN
  const right = filter.value.trim() ? Number(filter.value) : NaN
  const numeric = Number.isFinite(left) && Number.isFinite(right)
  const a = numeric ? left : text
  const b = numeric ? right : filter.value
  switch (filter.op) {
    case 'eq': return a === b
    case 'ne': return a !== b
    case 'gt': return a > b
    case 'ge': return a >= b
    case 'lt': return a < b
    case 'le': return a <= b
  }
}
