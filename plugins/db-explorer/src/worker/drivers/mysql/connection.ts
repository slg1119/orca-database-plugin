import mysql from 'mysql2'
import type { Connection, ConnectionOptions } from 'mysql2'
import { connect as dial, isIP, type Socket } from 'node:net'
import { checkServerIdentity, type TLSSocket } from 'node:tls'
import type { ResolvedTarget } from '../driver.ts'
import { castField } from './values.ts'
import { contextualError } from './errors.ts'

export function connectionOptions(target: ResolvedTarget): ConnectionOptions {
  const mode = target.tls.mode
  const options: ConnectionOptions = {
    // mysql2 uses host for TLS SNI and identity checks. The custom stream
    // still dials target.host, which may be the local end of an SSH tunnel.
    host: target.originalHost,
    port: target.port,
    database: target.database,
    user: target.user,
    password: target.password,
    stream: () => dial({ host: target.host, port: target.port }),
    connectTimeout: target.connectTimeoutMs,
    supportBigNumbers: true,
    bigNumberStrings: true,
    decimalNumbers: false,
    dateStrings: true,
    charset: 'utf8mb4',
    multipleStatements: false,
    rowsAsArray: true,
    typeCast: castField,
    jsonStrings: true
  }
  if (mode !== 'disable') {
    options.ssl = {
      ca: target.tls.ca,
      rejectUnauthorized: mode !== 'require',
      verifyIdentity: mode === 'verify-full' && !isIP(target.originalHost)
    }
  }
  return options
}

// mysql2 omits name verification for IP addresses. Verify IP SANs against
// originalHost too, including when the socket dials through a tunnel.
function verifyIpIdentity(connection: Connection, host: string): void {
  const tlsConnection = connection as Connection & {
    stream: TLSSocket
    startTLS: (callback: (error?: Error) => void) => void
  }
  const startTLS = tlsConnection.startTLS.bind(connection)
  tlsConnection.startTLS = callback => startTLS(error => {
    if (error) callback(error)
    else callback(checkServerIdentity(host, tlsConnection.stream.getPeerCertificate(true)))
  })
}

export function destroyConnection(connection: Connection): void {
  const stream = (connection as Connection & { stream: Socket }).stream
  connection.destroy()
  // mysql2's destroy() ends the writable side. Close the transport too, so a
  // long-running server query cannot keep a closed session pending.
  stream.destroy()
}

export async function connect(target: ResolvedTarget): Promise<Connection> {
  let connection: Connection | undefined
  try {
    connection = mysql.createConnection(connectionOptions(target))
    // Command errors use their query emitter; this catches idle socket errors.
    connection.on('error', () => {})
    if (target.tls.mode === 'verify-full' && isIP(target.originalHost)) {
      verifyIpIdentity(connection, target.originalHost)
    }
    const opened = connection
    await new Promise<void>((resolve, reject) => {
      opened.connect(error => error ? reject(error) : resolve())
    })
    return opened
  } catch (error) {
    if (connection) destroyConnection(connection)
    throw contextualError(error, target)
  }
}
