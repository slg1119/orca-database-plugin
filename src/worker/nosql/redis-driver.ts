import Redis from 'ioredis'
import { checkServerIdentity } from 'node:tls'
import type { ConnectionConfig } from '../../shared/model.ts'
import type { ResolvedTarget } from '../drivers/driver.ts'

export type RedisConnection = {
  client: Redis
  serverVersion: string
  select(databaseIndex: number): Promise<void>
  close(): Promise<void>
}

export async function openRedis(target: ResolvedTarget, conn: ConnectionConfig): Promise<RedisConnection> {
  const databaseIndex = conn.redis?.databaseIndex ?? 0
  if (!Number.isInteger(databaseIndex) || databaseIndex < 0 || databaseIndex > 15) throw new Error('Redis database index must be from 0 to 15')
  const tls = target.tls.mode === 'disable' ? undefined : {
    servername: target.originalHost,
    rejectUnauthorized: target.tls.mode === 'verify-ca' || target.tls.mode === 'verify-full',
    ...(target.tls.ca ? { ca: target.tls.ca } : {}),
    ...(target.tls.mode === 'verify-ca' ? { checkServerIdentity: () => undefined } : target.tls.mode === 'verify-full' ? { checkServerIdentity } : {})
  }
  const client = new Redis({
    host: target.host,
    port: target.port,
    username: target.user,
    password: target.password,
    db: databaseIndex,
    ...(tls ? { tls } : {}),
    connectTimeout: target.connectTimeoutMs,
    maxRetriesPerRequest: 1,
    retryStrategy: () => null,
    lazyConnect: true
  })
  try {
    await client.connect()
    let version = 'Redis'
    try {
      const info = await client.info('server')
      version = /^redis_version:([^\r\n]+)/m.exec(info)?.[1]?.trim() ?? version
    } catch { /* Some ACL users can browse keys without INFO server permission. */ }
    return {
      client,
      serverVersion: version,
      select: async index => {
        if (!Number.isInteger(index) || index < 0 || index > 15) throw new Error('Redis database index must be from 0 to 15')
        await client.select(index)
      },
      close: async () => { client.disconnect() }
    }
  } catch (error) {
    client.disconnect()
    throw error
  }
}

export function describeRedisError(error: unknown): { code: 'auth_failed' | 'network' | 'tls' | 'driver' | 'cancelled'; message: string } {
  const item = typeof error === 'object' && error !== null ? error as { code?: unknown; message?: unknown } : {}
  const code = typeof item.code === 'string' ? item.code : ''
  const message = typeof item.message === 'string' ? item.message : String(error ?? 'Unknown Redis error')
  const kind = /WRONGPASS|NOAUTH|invalid username-password pair|authentication required/i.test(message) ? 'auth_failed'
    : /TLS|SSL|certificate/i.test(message) ? 'tls'
      : /ECONN|EHOST|ENOTFOUND|EAI_AGAIN|ETIMEDOUT/.test(code) ? 'network' : 'driver'
  return { code: kind, message: code ? `${message} (${code})` : message }
}
