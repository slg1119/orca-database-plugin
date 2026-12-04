import type { SelectionAggregate } from './gridLogic.ts'

const integerTypes = new Set([
  'int2', 'int4', 'int8', 'int16', 'int32', 'int64', 'int128', 'int256',
  'uint8', 'uint16', 'uint32', 'uint64', 'uint128', 'uint256',
  'tinyint', 'smallint', 'mediumint', 'int', 'integer', 'bigint',
])

const numericTypes = new Set([
  ...integerTypes,
  'decimal', 'decimal32', 'decimal64', 'decimal128', 'decimal256', 'numeric', 'number',
  'money', 'smallmoney', 'real', 'float', 'float4', 'float8', 'float32', 'float64', 'double',
  'binary_float', 'binary_double',
])

function baseType(type: string): string {
  let value = type.trim()
  while (/^(?:Nullable|LowCardinality)\(/i.test(value)) value = value.slice(value.indexOf('(') + 1, -1).trim()
  return /^([a-z][a-z0-9_]*)/i.exec(value)?.[1]?.toLowerCase() ?? ''
}

export function isNumericColumnType(type: string): boolean {
  return numericTypes.has(baseType(type))
}

function declaredScale(type: string): number | undefined {
  const base = baseType(type)
  if (integerTypes.has(base)) return 0
  if (base === 'money' || base === 'smallmoney') return 4
  if (!['decimal', 'decimal32', 'decimal64', 'decimal128', 'decimal256', 'numeric', 'number'].includes(base)) return undefined
  const parameters = /\(\s*(\d+)\s*(?:,\s*(\d+)\s*)?\)/.exec(type)
  const scale = parameters?.[2] ?? (base.startsWith('decimal') ? parameters?.[1] : undefined)
  if (!parameters) return undefined
  return Math.min(1000, Math.max(0, Number(scale ?? 0)))
}

type DecimalParts = { integer: bigint; scale: number }

function parseDecimal(value: string): DecimalParts | null {
  const match = /^([+-]?)(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/.exec(value.trim())
  if (!match || (!match[2] && !match[3])) return null
  const exponent = Number(match[4] ?? 0)
  if (!Number.isSafeInteger(exponent) || Math.abs(exponent) > 1000) return null
  const fractional = match[3] ?? ''
  let digits = `${match[2] || '0'}${fractional}`.replace(/^0+(?=\d)/, '')
  let scale = fractional.length - exponent
  if (scale < 0) {
    digits += '0'.repeat(-scale)
    scale = 0
  }
  return { integer: (match[1] === '-' ? -1n : 1n) * BigInt(digits || '0'), scale }
}

export function formatAggregateValue(
  value: string,
  maximumFractionDigits: number,
  minimumFractionDigits = 0,
  locale?: string,
): string {
  const decimal = parseDecimal(value)
  if (!decimal) return value
  const scale = Math.min(1000, Math.max(0, Math.trunc(maximumFractionDigits)))
  const minimumScale = Math.min(scale, Math.max(0, Math.trunc(minimumFractionDigits)))
  let scaled = decimal.integer
  if (decimal.scale > scale) {
    const divisor = 10n ** BigInt(decimal.scale - scale)
    const quotient = scaled / divisor
    const remainder = scaled % divisor
    const roundUp = (remainder < 0n ? -remainder : remainder) * 2n >= divisor
    scaled = quotient + (roundUp ? (scaled < 0n ? -1n : 1n) : 0n)
  } else if (decimal.scale < scale) {
    scaled *= 10n ** BigInt(scale - decimal.scale)
  }

  const negative = scaled < 0n
  const magnitude = negative ? -scaled : scaled
  const factor = 10n ** BigInt(scale)
  const whole = magnitude / factor
  let fraction = scale ? (magnitude % factor).toString().padStart(scale, '0') : ''
  while (fraction.length > minimumScale && fraction.endsWith('0')) fraction = fraction.slice(0, -1)

  const numberFormat = new Intl.NumberFormat(locale, { useGrouping: true, maximumFractionDigits: 0 })
  let groupedWhole = numberFormat.format(negative ? -whole : whole)
  if (negative && whole === 0n && magnitude !== 0n) {
    const minusSign = new Intl.NumberFormat(locale).formatToParts(-1).find(part => part.type === 'minusSign')?.value ?? '-'
    groupedWhole = `${minusSign}${groupedWhole}`
  }
  if (!fraction) return groupedWhole

  const decimalSeparator = new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    .formatToParts(1.1).find(part => part.type === 'decimal')?.value ?? '.'
  const digitFormat = new Intl.NumberFormat(locale, { useGrouping: false, maximumFractionDigits: 0 })
  const localizedFraction = [...fraction].map(digit => digitFormat.format(BigInt(digit))).join('')
  return `${groupedWhole}${decimalSeparator}${localizedFraction}`
}

export function formatAggregateValues(
  aggregate: SelectionAggregate,
  columnTypes: readonly string[],
): { sum?: string; average?: string; min?: string; max?: string } {
  const numericColumns = columnTypes.filter(isNumericColumnType)
  const declaredScales = numericColumns
    .map(declaredScale)
    .filter((scale): scale is number => scale !== undefined)
  const observedScale = aggregate.scale ?? 0
  const ownScale = declaredScales.length ? Math.max(...declaredScales) : observedScale
  const averageScale = numericColumns.length > 0 && numericColumns.every(type => integerTypes.has(baseType(type)))
    ? 2
    : Math.min((declaredScales.length ? ownScale : observedScale) + 2, 4)

  return {
    ...(aggregate.sum !== undefined ? { sum: formatAggregateValue(aggregate.sum, ownScale, ownScale) } : {}),
    ...(aggregate.average !== undefined ? { average: formatAggregateValue(aggregate.average, averageScale) } : {}),
    ...(aggregate.min !== undefined ? { min: formatAggregateValue(aggregate.min, ownScale, ownScale) } : {}),
    ...(aggregate.max !== undefined ? { max: formatAggregateValue(aggregate.max, ownScale, ownScale) } : {}),
  }
}
