import * as rawParser from 'tedious/lib/value-parser.js'

type TypeParser = {
  readValue: (buffer: Buffer, offset: number, metadata: ValueMetadata, options: unknown) => { value: unknown; offset: number }
}
type ValueMetadata = {
  type?: { name?: string }
  precision?: number
  scale?: number
}

const patched = new WeakSet<object>()
const powersOfTen = Array.from({ length: 8 }, (_value, scale) => 10n ** BigInt(scale))

function littleEndian(buffer: Buffer, offset: number, length: number): bigint {
  let value = 0n
  for (let index = 0; index < length; index++) value |= BigInt(buffer[offset + index]!) << BigInt(index * 8)
  return value
}

function decimalText(buffer: Buffer, offset: number, dataLength: number, scale: number): string {
  const negative = buffer[offset + 1] !== 1
  const magnitude = littleEndian(buffer, offset + 2, dataLength - 1).toString().padStart(scale + 1, '0')
  const body = scale === 0 ? magnitude : magnitude.slice(0, -scale) + '.' + magnitude.slice(-scale)
  return (negative ? '-' : '') + body
}

function dateText(daysSinceOne: number): string {
  const date = new Date(0)
  date.setUTCHours(0, 0, 0, 0)
  date.setUTCFullYear(1, 0, 1)
  date.setUTCDate(date.getUTCDate() + daysSinceOne)
  const pad = (value: number, length = 2) => String(value).padStart(length, '0')
  return pad(date.getUTCFullYear(), 4) + '-' + pad(date.getUTCMonth() + 1) + '-' + pad(date.getUTCDate())
}

function timeValueText(ticks: bigint, scale: number): string {
  const ticksPerSecond = 10_000_000n
  const seconds = ticks / ticksPerSecond
  const hours = seconds / 3600n
  const minutes = (seconds % 3600n) / 60n
  const wholeSeconds = seconds % 60n
  const fraction = (ticks % ticksPerSecond).toString().padStart(7, '0').slice(0, scale)
  const pad = (value: bigint) => value.toString().padStart(2, '0')
  return pad(hours) + ':' + pad(minutes) + ':' + pad(wholeSeconds) + (scale ? '.' + fraction : '')
}

function timeTicks(buffer: Buffer, offset: number, length: number, scale: number): bigint {
  return littleEndian(buffer, offset, length) * powersOfTen[7 - scale]!
}

function timeText(buffer: Buffer, offset: number, length: number, scale: number): string {
  return timeValueText(timeTicks(buffer, offset, length, scale), scale)
}

function exactTemporal(buffer: Buffer, offset: number, dataLength: number, type: string, scale: number): string {
  const valueOffset = offset + 1
  if (type === 'Date') return dateText(Number(littleEndian(buffer, valueOffset, 3)))
  if (type === 'Time') return timeText(buffer, valueOffset, dataLength, scale)

  const timeLength = dataLength - (type === 'DateTimeOffset' ? 5 : 3)
  const time = timeText(buffer, valueOffset, timeLength, scale)
  const dateOffset = valueOffset + timeLength
  let days = littleEndian(buffer, dateOffset, 3)
  if (type !== 'DateTimeOffset') return dateText(Number(days)) + ' ' + time

  const offsetMinutes = buffer.readInt16LE(dateOffset + 3)
  let localTicks = timeTicks(buffer, valueOffset, timeLength, scale)
    + BigInt(offsetMinutes) * 60n * 10_000_000n
  const ticksPerDay = 86_400n * 10_000_000n
  while (localTicks < 0) { localTicks += ticksPerDay; days-- }
  while (localTicks >= ticksPerDay) { localTicks -= ticksPerDay; days++ }
  const absoluteOffset = Math.abs(offsetMinutes)
  const zone = (offsetMinutes < 0 ? '-' : '+')
    + String(Math.floor(absoluteOffset / 60)).padStart(2, '0')
    + ':' + String(absoluteOffset % 60).padStart(2, '0')
  return dateText(Number(days)) + ' ' + timeValueText(localTicks, scale) + zone
}

/** Tedious currently converts DECIMAL and temporal TDS payloads through JS number/Date. */
export function installExactValueParser(): void {
  const parser = (rawParser as unknown as { default: TypeParser }).default
  if (patched.has(parser)) return
  const readValue = parser.readValue.bind(parser)
  parser.readValue = (buffer, offset, metadata, options) => {
    const result = readValue(buffer, offset, metadata, options)
    const name = metadata.type?.name ?? ''
    const type = name.toLowerCase()
    if ((type === 'decimaln' || type === 'numericn') && result.value !== null) {
      const dataLength = buffer.readUInt8(offset)
      result.value = decimalText(buffer, offset, dataLength, metadata.scale ?? 0)
    } else if (['date', 'time', 'datetime2', 'datetimeoffset'].includes(type) && result.value !== null) {
      const dataLength = buffer.readUInt8(offset)
      const scale = Math.max(0, Math.min(7, metadata.scale ?? 0))
      result.value = exactTemporal(buffer, offset, dataLength, name, scale)
    }
    return result
  }
  patched.add(parser)
}
