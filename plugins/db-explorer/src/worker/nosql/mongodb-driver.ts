import { MongoClient, type Db, type MongoClientOptions } from 'mongodb'
import type { ConnectionConfig } from '../../shared/model.ts'
import { sanitizeMongoUri } from '../../shared/nosql/mongodb-uri.ts'
import type { ResolvedTarget } from '../drivers/driver.ts'

export type MongoConnection = {
  client: MongoClient
  serverVersion: string
  db(name?: string): Db
  close(): Promise<void>
}

function targetUri(target: ResolvedTarget, conn: ConnectionConfig): string {
  const configured = conn.mongodb?.connectionString?.trim()
  if (configured) {
    const sanitized = sanitizeMongoUri(configured)
    if (sanitized.username || sanitized.password) throw new Error('Remove credentials from the MongoDB connection string and enter them in Personal settings')
    return sanitized.connectionString
  }
  const host = target.host.includes(':') && !target.host.startsWith('[') ? `[${target.host}]` : target.host
  const database = target.database ? encodeURIComponent(target.database) : ''
  return `mongodb://${host}:${target.port}/${database}`
}

export async function openMongo(target: ResolvedTarget, conn: ConnectionConfig): Promise<MongoConnection> {
  if (conn.ssh && conn.mongodb?.connectionString) throw new Error('MongoDB connection strings cannot use an SSH tunnel; configure host and port instead')
  const uri = targetUri(target, conn)
  const tlsMode = target.tls.mode
  const options: MongoClientOptions = {
    ...(target.user ? { auth: { username: target.user, ...(target.password ? { password: target.password } : {}) } } : {}),
    ...(conn.mongodb?.authSource ? { authSource: conn.mongodb.authSource } : {}),
    ...(tlsMode !== 'disable' ? { tls: true } : {}),
    ...(tlsMode === 'require' ? { tlsAllowInvalidCertificates: true, tlsAllowInvalidHostnames: true } : {}),
    ...(tlsMode === 'verify-ca' ? { tlsAllowInvalidHostnames: true } : {}),
    ...(tlsMode !== 'disable' && !conn.mongodb?.connectionString ? { servername: target.originalHost } : {}),
    ...(tlsMode !== 'disable' && target.tls.caFile ? { tlsCAFile: target.tls.caFile } : {}),
    serverSelectionTimeoutMS: target.connectTimeoutMs,
    maxPoolSize: 2,
    minPoolSize: 0
  }
  const client = new MongoClient(uri, options)
  try {
    await client.connect()
    const info = await client.db('admin').command({ buildInfo: 1 })
    const version = typeof info.version === 'string' ? info.version : 'MongoDB'
    return { client, serverVersion: version, db: name => client.db(name || target.database), close: () => client.close() }
  } catch (error) {
    await client.close().catch(() => {})
    throw error
  }
}

export function describeMongoError(error: unknown): { code: 'auth_failed' | 'network' | 'tls' | 'driver' | 'cancelled'; message: string } {
  const item = typeof error === 'object' && error !== null ? error as { code?: unknown; name?: unknown; message?: unknown } : {}
  const code = typeof item.code === 'string' ? item.code : typeof item.name === 'string' ? item.name : ''
  const message = typeof item.message === 'string' ? item.message : String(error ?? 'Unknown MongoDB error')
  const kind = /AuthenticationFailed|Authentication failed|bad auth|Unauthorized|code 18/i.test(`${code} ${message}`) ? 'auth_failed'
    : /TLS|SSL|certificate|CERT_/.test(`${code} ${message}`) ? 'tls'
      : /MongoNetwork|ECONN|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|server selection timed out/i.test(`${code} ${message}`) ? 'network' : 'driver'
  return { code: kind, message: code ? `${message} (${code})` : message }
}
