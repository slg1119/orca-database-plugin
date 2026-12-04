import type { Column, RawValue } from '../../../shared/model.ts'

function unwrappedType(type: string): string {
  let value = type.trim()
  while (/^(?:Nullable|LowCardinality)\(/i.test(value)) value = value.slice(value.indexOf('(') + 1, -1).trim()
  return value
}

export function toRawValue(value: unknown, type = ''): RawValue {
  if (value === null || value === undefined) return null
  if (value instanceof Uint8Array) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  const normalized = unwrappedType(type)
  if (typeof value === 'string') {
    if (/^(?:U?Int(?:8|16|32)|Float(?:32|64)|Bool)$/i.test(normalized) && value !== '') {
      const number = Number(value)
      if (Number.isFinite(number) && (!/^(?:U?Int(?:8|16|32))$/i.test(normalized) || Number.isSafeInteger(number))) return number
    }
    if (/^(?:U?Int(?:64|128|256))$/i.test(normalized) && /^-?\d+$/.test(value)) {
      const number = Number(value)
      if (Number.isSafeInteger(number)) return number
    }
    const decimal = /^Decimal(?:32|64|128|256)?\(\s*\d+\s*,\s*(\d+)\s*\)$/i.exec(normalized)
    if (decimal && /^-?\d+(?:\.\d+)?$/.test(value)) {
      const scale = Number(decimal[1])
      const [whole, fraction = ''] = value.split('.')
      return scale === 0 ? whole! : whole + '.' + fraction.padEnd(scale, '0').slice(0, scale)
    }
    return value
  }
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') {
    if (/^(?:U?Int(?:64|128|256)|Decimal(?:32|64|128|256)?\()/i.test(normalized)) return String(value)
    return value
  }
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'object') return JSON.stringify(value) ?? String(value)
  return String(value)
}

export function columnFromMetadata(metadata: { name: string; type: string }): Column {
  return {
    name: metadata.name,
    type: metadata.type,
    nullable: /^Nullable\(/i.test(metadata.type),
    isPrimaryKey: false
  }
}
