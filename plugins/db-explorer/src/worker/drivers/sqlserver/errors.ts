import type { DriverErrorInfo, ResolvedTarget } from '../driver.ts'

type ErrorFields = {
  code?: unknown
  number?: unknown
  message?: unknown
  address?: unknown
  hostname?: unknown
  port?: unknown
}

function fields(error: unknown): ErrorFields {
  return typeof error === 'object' && error !== null ? error : {}
}

function messageOf(error: unknown): string {
  const message = fields(error).message
  return typeof message === 'string' ? message : String(error ?? 'Unknown SQL Server error')
}

const networkCodes = new Set(['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET', 'EPIPE'])
const tlsCodes = /^(?:ERR_TLS|ERR_SSL|CERT_|SELF_SIGNED_|DEPTH_ZERO_SELF_SIGNED|UNABLE_TO_(?:VERIFY|GET_ISSUER)|INVALID_CA|CRL_)/
const classifications = new WeakMap<Error, DriverErrorInfo['code']>()

function classify(error: ErrorFields, message: string): DriverErrorInfo['code'] {
  const code = String(error.code ?? '')
  const number = Number(error.number)
  if (number === 18456 || number === 18452 || /^(?:28000|28[A-Z0-9]{3})$/.test(code)) return 'auth_failed'
  if (code === 'ECANCEL' || code === 'ABORT_ERR' || /request was canceled|operation cancelled|operation canceled/i.test(message)) return 'cancelled'
  if (networkCodes.has(code) || /connection timeout|failed to connect|socket hang up/i.test(message)) return 'network'
  if (tlsCodes.test(code) || /certificate|TLS handshake|SSL provider/i.test(message)) return 'tls'
  return 'driver'
}

export function connectionError(error: unknown, target: Pick<ResolvedTarget, 'host' | 'port' | 'password'>): Error {
  const raw = messageOf(error)
  const message = target.password ? raw.replaceAll(target.password, '[redacted]') : raw
  const fieldsOfError = fields(error)
  const safe = Object.assign(new Error(message), {
    code: fieldsOfError.code,
    number: fieldsOfError.number,
    address: target.host,
    port: target.port
  })
  classifications.set(safe, classify(fieldsOfError, message))
  return safe
}

export function describeError(error: unknown): DriverErrorInfo {
  const value = fields(error)
  const message = messageOf(error)
  const code = typeof value.code === 'string' ? value.code : ''
  const kind = error instanceof Error ? classifications.get(error) : undefined
  const mapped = kind ?? classify(value, message)
  const result: DriverErrorInfo = {
    code: mapped,
    message: code || value.number != null ? message + ' (' + String(value.number ?? code) + ')' : message
  }
  if (mapped === 'network') {
    const host = value.address ?? value.hostname
    if (typeof host === 'string') {
      const endpoint = (host.includes(':') ? '[' + host + ']' : host) + (value.port != null ? ':' + value.port : '')
      if (!message.includes(endpoint)) result.message = endpoint + ': ' + result.message
    }
  }
  return result
}
