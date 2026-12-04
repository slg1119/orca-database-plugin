import type { DriverErrorInfo, ResolvedTarget } from '../driver.ts'

type ErrorFields = { code?: unknown; message?: unknown; cause?: unknown; address?: unknown; hostname?: unknown; port?: unknown; position?: unknown }
const classifications = new WeakMap<Error, DriverErrorInfo['code']>()
const networkCodes = new Set(['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'EPIPE', 'HPE_HEADER_OVERFLOW'])
const tlsCodes = /^(?:ERR_TLS|ERR_SSL|CERT_|SELF_SIGNED_|DEPTH_ZERO_SELF_SIGNED|UNABLE_TO_(?:VERIFY|GET_ISSUER)|INVALID_CA|CRL_)/

function fields(error: unknown): ErrorFields {
  return typeof error === 'object' && error !== null ? error : {}
}

function messageOf(error: unknown): string {
  const message = fields(error).message
  return typeof message === 'string' ? message : String(error ?? 'Unknown ClickHouse error')
}

function classify(code: string, message: string): DriverErrorInfo['code'] {
  if (code === 'AbortError' || code === 'ABORT_ERR' || /query (?:was )?cancelled|query (?:was )?canceled|aborted/i.test(message)) return 'cancelled'
  if (networkCodes.has(code) || /connect timeout|socket hang up|connection refused/i.test(message)) return 'network'
  if (tlsCodes.test(code) || /certificate|TLS handshake|SSL routines/i.test(message)) return 'tls'
  if (/authentication failed|unknown user|code: 516|wrong password/i.test(message)) return 'auth_failed'
  return 'driver'
}

export function connectionError(error: unknown, target: Pick<ResolvedTarget, 'host' | 'port' | 'password'>): Error {
  const original = messageOf(error)
  const message = target.password ? original.replaceAll(target.password, '[redacted]') : original
  const source = fields(error)
  const code = String(source.code ?? '')
  const safe = Object.assign(new Error(message), {
    code: source.code,
    address: target.host,
    port: target.port,
    cause: source.cause
  })
  classifications.set(safe, classify(code, message))
  return safe
}

export function describeError(error: unknown): DriverErrorInfo {
  const value = fields(error)
  const code = typeof value.code === 'string' ? value.code : ''
  const message = messageOf(error)
  const kind = error instanceof Error ? classifications.get(error) : undefined
  const mapped = kind ?? classify(code, message)
  const result: DriverErrorInfo = { code: mapped, message: code ? message + ' (' + code + ')' : message }
  if (mapped === 'network') {
    const host = value.address ?? value.hostname
    if (typeof host === 'string') {
      const endpoint = (host.includes(':') ? '[' + host + ']' : host) + (value.port != null ? ':' + value.port : '')
      if (!message.includes(endpoint)) result.message = endpoint + ': ' + result.message
    }
  }
  const rawPosition = Number(value.position)
  const messagePosition = /\b(?:position|col)\s+(\d+)\b/i.exec(message)?.[1]
  const position = Number.isInteger(rawPosition) && rawPosition > 0 ? rawPosition : Number(messagePosition)
  if (Number.isInteger(position) && position > 0) result.position = position - 1
  return result
}
