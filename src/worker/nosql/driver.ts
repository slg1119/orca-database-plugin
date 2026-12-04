import type { ConnectionConfig } from '../../shared/model.ts'
import type { ResolvedTarget } from '../drivers/driver.ts'
import type { MongoConnection } from './mongodb-driver.ts'
import type { RedisConnection } from './redis-driver.ts'

export type NoSqlDriverId = 'redis' | 'mongodb'
export type NoSqlErrorInfo = { code: 'auth_failed' | 'network' | 'tls' | 'driver' | 'cancelled'; message: string }

export type RedisNoSqlDriver = {
  readonly id: 'redis'
  open(target: ResolvedTarget, conn: ConnectionConfig): Promise<RedisConnection>
  describeError(error: unknown): NoSqlErrorInfo
}

export type MongoNoSqlDriver = {
  readonly id: 'mongodb'
  open(target: ResolvedTarget, conn: ConnectionConfig): Promise<MongoConnection>
  describeError(error: unknown): NoSqlErrorInfo
}

export type NoSqlDriver = RedisNoSqlDriver | MongoNoSqlDriver
