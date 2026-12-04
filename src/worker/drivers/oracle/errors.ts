import type { DriverErrorInfo, ResolvedTarget } from '../driver.ts'

type OracleError = { code?: string; errorNum?: number; offset?: number; message?: string; cause?: unknown }

function details(error: unknown): OracleError {
  return typeof error === 'object' && error !== null ? error as OracleError : {}
}

export function describeError(error: unknown): DriverErrorInfo {
  const e = details(error)
  const libraryCode = e.code ?? (e.errorNum ? 'ORA-' + String(e.errorNum).padStart(5, '0') : '')
  const raw = e.message ?? String(error ?? 'Unknown Oracle error')
  const message = libraryCode && !raw.includes(libraryCode) ? libraryCode + ': ' + raw : raw
  const cause = details(e.cause)
  const diagnostic = [libraryCode, raw, cause.code, cause.message].join(' ')
  let code: DriverErrorInfo['code'] = 'driver'
  if (/\bORA-01013\b/.test(diagnostic)) code = 'cancelled'
  else if (/\bORA-(01017|28000|28001|28040)\b/.test(diagnostic)) code = 'auth_failed'
  else if (/\b(?:ORA-(29024|28759|28860|28865|28864)|NJS-(505|506|507|508|529)|ERR_TLS_\w+|ERR_SSL_\w+|CERT_HAS_EXPIRED|DEPTH_ZERO_SELF_SIGNED_CERT|SELF_SIGNED_CERT_IN_CHAIN|UNABLE_TO_VERIFY_LEAF_SIGNATURE|UNABLE_TO_GET_ISSUER_CERT_LOCALLY)\b/i.test(diagnostic)
    || /TLS handshake|certificate (?:validation|verification|unauthorized|has expired)|self[- ]signed certificate/i.test(diagnostic)) code = 'tls'
  else if (/\b(?:ORA-(12154|12170|12505|12514|12535|12541|12543|12545|12547)|NJS-(500|501|503|504|510|511|521)|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ECONNRESET|EAI_AGAIN)\b/i.test(diagnostic)
    || /connect(?:ion)?(?: request)? (?:timed out|timeout)/i.test(diagnostic)) code = 'network'
  return { code, message, ...(typeof e.offset === 'number' && e.offset > 0 ? { position: e.offset } : {}) }
}

export function safeError(error: unknown, target: ResolvedTarget, connecting = false): Error {
  const e = details(error)
  const description = describeError(error)
  let message = description.message
  if ((connecting || description.code === 'network') && description.code === 'network') {
    message = target.host + ':' + target.port + ': ' + message
  }
  if (target.password) message = message.replaceAll(target.password, '[redacted]')
  return Object.assign(new Error(message), {
    code: e.code, errorNum: e.errorNum, offset: e.offset,
  })
}
