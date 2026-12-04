import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { ConnectionConfig } from '../../src/shared/model.ts'
import type { ResolvedTarget } from '../../src/worker/drivers/driver.ts'
import { openRedis } from '../../src/worker/nosql/redis-driver.ts'

const host = process.env.REDIS_HOST ?? '127.0.0.1'
const target: ResolvedTarget = {
  host, originalHost: host, port: Number(process.env.REDIS_PORT ?? '56379'), database: undefined,
  user: undefined, password: undefined, tls: { mode: 'disable' }, readOnly: false,
  connectTimeoutMs: 3000, purpose: 'console'
}
const conn: ConnectionConfig = { id: 'redis-it', name: 'Redis integration', driver: 'redis', host, port: target.port, readOnly: false, redis: { databaseIndex: 0 } }
let connection: Awaited<ReturnType<typeof openRedis>>

describe('Redis real database', { skip: process.env.DB_IT !== '1' }, () => {
  before(async () => {
    connection = await openRedis(target, conn)
    await connection.client.set('dbx:it:string', '{"ok":true}')
    await connection.client.hset('dbx:it:hash', 'field', 'value')
    await connection.client.rpush('dbx:it:list', 'first', 'second')
  })
  after(async () => {
    if (connection) {
      await connection.client.unlink('dbx:it:string', 'dbx:it:hash', 'dbx:it:list').catch(() => {})
      await connection.close()
    }
  })
  test('connects, reports server info and reads key values from the configured database', async () => {
    assert.match(connection.serverVersion, /^\d/)
    assert.equal(await connection.client.get('dbx:it:string'), '{"ok":true}')
    assert.deepEqual(await connection.client.hgetall('dbx:it:hash'), { field: 'value' })
    assert.deepEqual(await connection.client.lrange('dbx:it:list', 0, -1), ['first', 'second'])
    const [cursor, keys] = await connection.client.scan('0', 'MATCH', 'dbx:it:*', 'COUNT', '20')
    assert.equal(cursor, '0')
    assert.ok(keys.includes('dbx:it:string'))
  })
})
