import type { DriverErrorInfo, ResolvedTarget } from '../driver.ts'

type ErrorFields = {
  code?: unknown
  message?: unknown
  position?: unknown
  address?: unknown
  hostname?: unknown
  port?: unknown
}

function fields(error: unknown): ErrorFields {
  return typeof error === 'object' && error !== null ? error : {}
}

function messageOf(error: unknown): string {
  const message = fields(error).message
  return typeof message === 'string' ? message : String(error ?? 'Unknown PostgreSQL error')
}

const networkCodes = new Set([
  'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH',
  'ECONNRESET', 'ECONNABORTED', 'EPIPE', 'EAI_AGAIN'
])

function classify(code: string, message: string): DriverErrorInfo['code'] {
  if (/^28[A-Z0-9]{3}$/.test(code)) return 'auth_failed'
  if (code === '57014') return 'cancelled'
  if (networkCodes.has(code) || /^08[A-Z0-9]{3}$/.test(code)) return 'network'
  if (/^(ERR_(TLS|SSL|OSSL)|CERT_|SELF_SIGNED_|DEPTH_ZERO_SELF_SIGNED|UNABLE_TO_(VERIFY|GET_ISSUER)|INVALID_CA|INVALID_PURPOSE|CRL_)/.test(code)) {
    return 'tls'
  }
  // SQLSTATE is authoritative; server messages can contain arbitrary SQL or user text.
  if (/^[A-Z0-9]{5}$/.test(code)) return 'driver'
  if (/password authentication failed|no password supplied|client password must be a string/i.test(message)) return 'auth_failed'
  if (/connection timeout|timeout expired|connection terminated|connect.*timed out/i.test(message)) return 'network'
  if (/SSL connection|TLS handshake|certificate (?:has expired|verify failed|chain|is not yet valid)|self.signed certificate/i.test(message)) return 'tls'
  return 'driver'
}

// Store only the classification, never the original error that may contain credentials.
const classifications = new WeakMap<Error, DriverErrorInfo['code']>()

export function connectionError(error: unknown, target: Pick<ResolvedTarget, 'host' | 'port' | 'password'>): Error {
  const { code, position } = fields(error)
  const original = messageOf(error)
  const kind = classify(typeof code === 'string' ? code : '', original)
  const message = target.password ? original.replaceAll(target.password, '[redacted]') : original
  const safe = Object.assign(new Error(message), { code, position, address: target.host, port: target.port })
  classifications.set(safe, kind)
  return safe
}

export function describeError(error: unknown): DriverErrorInfo {
  const e = fields(error)
  const code = typeof e.code === 'string' ? e.code : ''
  const message = messageOf(error)
  const kind = (error instanceof Error ? classifications.get(error) : undefined) ?? classify(code, message)
  const result: DriverErrorInfo = { code: kind, message: code ? message + ' (' + code + ')' : message }
  if (kind === 'network') {
    const host = e.address ?? e.hostname
    if (typeof host === 'string') {
      const endpoint = (host.includes(':') ? '[' + host + ']' : host) + (e.port != null ? ':' + e.port : '')
      if (!message.includes(endpoint)) result.message = endpoint + ': ' + result.message
    }
  }
  const position = Number(e.position)
  if (Number.isInteger(position) && position > 0) result.position = position - 1
  return result
}
