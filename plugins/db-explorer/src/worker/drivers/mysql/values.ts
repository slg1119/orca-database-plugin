import mysql from 'mysql2'
import type { FieldPacket, TypeCastField } from 'mysql2'
import type { Column, RawValue } from '../../../shared/model.ts'

export function convertValue(value: unknown): RawValue {
  if (value == null) return null
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Uint8Array) return new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
  if (typeof value === 'bigint') return value.toString()
  return JSON.stringify(value) ?? String(value)
}

export function castField(field: TypeCastField, next: () => unknown): unknown {
  if (field.type === 'JSON' || field.extendedFormat === 'json') return field.string('utf8')
  if (field.type === 'BIT' && field.length === 1) {
    const bytes = field.buffer()
    return bytes === null ? null : bytes[0]
  }
  // The MySQL spatial protocol contains a binary SRID + WKB, not a text value.
  // Keep every byte in its hex representation.
  if (field.type === 'GEOMETRY') return field.buffer()?.toString('hex') ?? null
  if (field.type === 'VECTOR') {
    const value = next()
    return value == null ? null : JSON.stringify(Array.from(value as ArrayLike<number>))
  }
  return next()
}

const sqlTypeNames: Record<string, string> = {
  TINY: 'TINYINT', SHORT: 'SMALLINT', LONG: 'INT', LONGLONG: 'BIGINT',
  INT24: 'MEDIUMINT', NEWDECIMAL: 'DECIMAL'
}

export function columnFromField(field: FieldPacket): Column {
  const typeNumber = field.columnType ?? field.type
  const wireName = typeNumber === undefined ? 'UNKNOWN' : (mysql.Types as unknown as Record<number, string>)[typeNumber] ?? 'UNKNOWN'
  const binary = field.characterSet === 63 || field.charsetNr === 63
  let type = sqlTypeNames[wireName] ?? wireName
  if (wireName === 'STRING') type = binary ? 'BINARY' : 'CHAR'
  if (wireName === 'VAR_STRING' || wireName === 'VARCHAR') type = binary ? 'VARBINARY' : 'VARCHAR'
  if (wireName.endsWith('BLOB')) type = wireName.replace('_', '').replace('BLOB', binary ? 'BLOB' : 'TEXT')
  if (typeof field.flags === 'number') {
    // MySQL protocol flags: NOT_NULL = 1, ENUM = 256, SET = 2048.
    if (field.flags & 256) type = 'ENUM'
    if (field.flags & 2048) type = 'SET'
    return { name: field.name, type, nullable: !(field.flags & 1) }
  }
  return { name: field.name, type }
}
