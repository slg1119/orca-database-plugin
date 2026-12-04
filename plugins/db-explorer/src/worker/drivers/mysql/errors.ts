import type { DriverErrorInfo, ResolvedTarget } from '../driver.ts'

type ErrorFields = {
  code?: string
  errno?: number | string
  sqlState?: string
  sqlMessage?: string
  message?: string
  host?: string
  address?: string
  port?: number
}

const NETWORK_CODES = new Set([
  'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'ENETUNREACH',
  'ECONNRESET', 'EPIPE', 'EAI_AGAIN', 'PROTOCOL_CONNECTION_LOST'
])

function fields(error: unknown): ErrorFields {
  return error && typeof error === 'object' ? error as ErrorFields : { message: String(error) }
}

export function describeError(error: unknown): DriverErrorInfo {
  const e = fields(error)
  const message = e.sqlMessage ?? e.message ?? 'Unknown MySQL error'
  const code = e.code ?? ''
  const details = [code, e.errno, e.sqlState ? 'SQLSTATE ' + e.sqlState : ''].filter(Boolean).join(', ')
  const fullMessage = details ? message + ' (' + details + ')' : message
  if (e.errno === 1045 || code === 'ER_ACCESS_DENIED_ERROR' || e.sqlState === '28000' ||
      code === 'ER_DBACCESS_DENIED_ERROR') {
    return { code: 'auth_failed', message: fullMessage }
  }
  if (e.errno === 1317 || code === 'ER_QUERY_INTERRUPTED') {
    return { code: 'cancelled', message: fullMessage }
  }
  if (/SSL|TLS|CERT|SELF_SIGNED|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER/i.test(code) ||
      (!e.sqlState && /certificate|secure connection|ssl handshake|tls handshake/i.test(message))) {
    return { code: 'tls', message: fullMessage }
  }
  if (NETWORK_CODES.has(code) || (!e.sqlState && /connect(?:ion)? (?:timed out|timeout)/i.test(message))) {
    const host = e.host ?? e.address
    const endpoint = host && e.port !== undefined ? (host.includes(':') ? '[' + host + ']' : host) + ':' + e.port : host
    return { code: 'network', message: endpoint ? endpoint + ': ' + fullMessage : fullMessage }
  }
  return { code: 'driver', message: fullMessage }
}

/** Keep endpoint context without leaking the original error's SQL or credentials. */
export function contextualError(error: unknown, target: Pick<ResolvedTarget, 'host' | 'port' | 'password'>): Error {
  const e = fields(error)
  const message = e.sqlMessage ?? e.message ?? 'Unknown MySQL error'
  return Object.assign(new Error(target.password ? message.replaceAll(target.password, '[redacted]') : message), {
    code: e.code, errno: e.errno, sqlState: e.sqlState, host: target.host, port: target.port
  })
}
