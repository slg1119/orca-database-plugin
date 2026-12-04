import type { Column, RawValue } from '../../../shared/model.ts'
import type { OracleMetadata } from './native.ts'
import { oracledb } from './native.ts'

export function fetchTypeHandler(metadata: OracleMetadata): { type: OracleMetadata['dbType'] } | undefined {
  const type = (metadata.dbTypeName ?? metadata.dbType.columnTypeName).toUpperCase()
  if (type === 'NUMBER') return { type: oracledb.DB_TYPE_VARCHAR }
  if (type === 'DATE' || type.startsWith('TIMESTAMP')) return { type: oracledb.DB_TYPE_VARCHAR }
  if (type === 'CLOB') return { type: oracledb.DB_TYPE_LONG }
  if (type === 'NCLOB') return { type: oracledb.DB_TYPE_LONG_NVARCHAR }
  if (type === 'BLOB') return { type: oracledb.DB_TYPE_LONG_RAW }
  if (type === 'JSON') return { type: oracledb.DB_TYPE_VARCHAR }
  return undefined
}

export function columnFromMetadata(metadata: OracleMetadata): Column {
  const rawType = metadata.dbTypeName ?? metadata.dbType.columnTypeName
  let type = rawType
  if (rawType.toUpperCase() === 'NUMBER' && metadata.precision) {
    type = `NUMBER(${metadata.precision},${metadata.scale ?? 0})`
  }
  return {
    name: metadata.name,
    type,
    ...(typeof metadata.nullable === 'boolean' ? { nullable: metadata.nullable } : {}),
  }
}

function intervalText(value: Record<string, unknown>): string | undefined {
  if (['years', 'months'].some(key => key in value)) {
    return `${value.years ?? 0}-${String(value.months ?? 0).padStart(2, '0')}`
  }
  if (['days', 'hours', 'minutes', 'seconds', 'fseconds'].some(key => key in value)) {
    const fraction = String(value.fseconds ?? 0).padStart(9, '0').replace(/0+$/, '')
    return `${value.days ?? 0} ${String(value.hours ?? 0).padStart(2, '0')}:${String(value.minutes ?? 0).padStart(2, '0')}:${String(value.seconds ?? 0).padStart(2, '0')}${fraction ? '.' + fraction : ''}`
  }
  return undefined
}

export function toRawValue(value: unknown): RawValue {
  if (value === null || value === undefined) return null
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (typeof value === 'bigint') return value.toString()
  if (value instanceof Uint8Array) return new Uint8Array(value)
  if (Array.isArray(value)) return JSON.stringify(value)
  if (ArrayBuffer.isView(value) && 'length' in value) return JSON.stringify(Array.from(value as unknown as ArrayLike<number>))
  if (typeof value === 'object') {
    const candidate = value as Record<string, unknown>
    const interval = intervalText(candidate)
    if (interval) return interval
    if (typeof candidate.toJSON === 'function') return JSON.stringify(candidate.toJSON())
    return JSON.stringify(value)
  }
  return String(value)
}

function pad(value: number, length = 2): string {
  return String(value).padStart(length, '0')
}

export function temporalText(value: unknown, type: string): string {
  if (!(value instanceof Date)) return String(value)
  const normalized = type.toUpperCase()
  if (normalized.includes('WITH TIME ZONE') || normalized.includes('WITH LOCAL TIME ZONE')) {
    // Thin has already reduced temporal values to JS Date, losing nanoseconds and the original zone offset.
    const utc = `${pad(value.getUTCFullYear(), 4)}-${pad(value.getUTCMonth() + 1)}-${pad(value.getUTCDate())} ${pad(value.getUTCHours())}:${pad(value.getUTCMinutes())}:${pad(value.getUTCSeconds())}`
    return utc + '.' + pad(value.getUTCMilliseconds(), 3) + ' +00:00'
  }
  const local = `${pad(value.getFullYear(), 4)}-${pad(value.getMonth() + 1)}-${pad(value.getDate())} ${pad(value.getHours())}:${pad(value.getMinutes())}:${pad(value.getSeconds())}`
  if (normalized === 'DATE') return local
  const milliseconds = value.getMilliseconds()
  return milliseconds ? local + '.' + pad(milliseconds, 3) : local
}
