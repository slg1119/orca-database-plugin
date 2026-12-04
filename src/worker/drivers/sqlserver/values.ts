import type { Column, RawValue } from '../../../shared/model.ts'

export type SqlServerMetadata = {
  colName?: string
  type?: { name?: string }
  dataLength?: number
  precision?: number
  scale?: number
  flags?: { nullable?: boolean }
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0')
}

export function temporalText(value: Date, type: string): string {
  const normalized = type.toLowerCase()
  const year = pad(value.getUTCFullYear(), 4)
  const month = pad(value.getUTCMonth() + 1)
  const day = pad(value.getUTCDate())
  if (normalized === 'date') return year + '-' + month + '-' + day
  const time = pad(value.getUTCHours()) + ':' + pad(value.getUTCMinutes()) + ':' + pad(value.getUTCSeconds())
  if (normalized === 'time') return time + '.' + pad(value.getUTCMilliseconds(), 3)
  return year + '-' + month + '-' + day + ' ' + time + '.' + pad(value.getUTCMilliseconds(), 3)
}

export function toRawValue(value: unknown, type = ''): RawValue {
  if (value === null || value === undefined) return null
  if (value instanceof Uint8Array) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Date) return temporalText(value, type)
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'object' && typeof (value as { toString?: unknown }).toString === 'function') {
    return String(value)
  }
  return String(value)
}

export function columnType(metadata: SqlServerMetadata): string {
  const name = String(metadata.type?.name ?? 'unknown').toUpperCase()
  if (['DECIMAL', 'NUMERIC'].includes(name) && metadata.precision !== undefined) {
    return name + '(' + metadata.precision + ',' + (metadata.scale ?? 0) + ')'
  }
  if (['VARCHAR', 'NVARCHAR', 'CHAR', 'NCHAR', 'VARBINARY', 'BINARY'].includes(name) && metadata.dataLength !== undefined) {
    const length = name.startsWith('N') ? metadata.dataLength / 2 : metadata.dataLength
    return name + '(' + (length < 0 || metadata.dataLength === 0xffff ? 'max' : length) + ')'
  }
  if (['DATETIME2', 'DATETIMEOFFSET', 'TIME'].includes(name) && metadata.scale !== undefined) {
    return name + '(' + metadata.scale + ')'
  }
  return name
}

export function columnFromMetadata(metadata: SqlServerMetadata): Column {
  return {
    name: String(metadata.colName ?? ''),
    type: columnType(metadata),
    ...(typeof metadata.flags?.nullable === 'boolean' ? { nullable: metadata.flags.nullable } : {})
  }
}
