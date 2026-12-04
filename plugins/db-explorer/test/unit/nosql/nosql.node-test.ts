import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ObjectId, Long } from 'bson'
import type { RedisConnection } from '../../../src/worker/nosql/redis-driver.ts'
import { inspectRedisKey } from '../../../src/worker/handlers/nosql.ts'
import {
  formatRedisString, groupRedisKeys, isRedisReadCommand, parseRedisCommand,
  redisCommandRequiresConfirmation
} from '../../../src/shared/nosql/redis.ts'
import { mongoCommandIsReadOnly, mongoStatementRequiresConfirmation, parseMongoEjson, parseMongoStatement } from '../../../src/shared/nosql/mongodb.ts'
import { sanitizeMongoUri } from '../../../src/shared/nosql/mongodb-uri.ts'

function fakeRedis(type: string, methods: Record<string, (...args: unknown[]) => unknown> = {}): RedisConnection {
  const client = {
    type: async () => type,
    ttl: async () => 30,
    call: async () => 96,
    ...methods
  }
  return { client: client as never, serverVersion: '7.0', select: async () => {}, close: async () => {} }
}

test('Redis command parser keeps quoted arguments together and blocks multiple lines', () => {
  assert.deepEqual(parseRedisCommand('HSET profile:1 "display name" \'Ada Lovelace\''), {
    name: 'HSET', args: ['profile:1', 'display name', 'Ada Lovelace']
  })
  assert.deepEqual(parseRedisCommand('get foo\\ bar'), { name: 'GET', args: ['foo bar'] })
  assert.throws(() => parseRedisCommand('GET foo\nDEL foo'), /one Redis command/)
  assert.throws(() => parseRedisCommand('GET "unfinished'), /unclosed quote/)
})

test('Redis SCAN keys become sorted colon folders while keeping type and TTL', () => {
  assert.deepEqual(groupRedisKeys([
    { key: 'user:42:name', type: 'string', ttl: 15 },
    { key: 'user:42:roles', type: 'set', ttl: -1 },
    { key: 'cache:item', type: 'hash', ttl: 0 }
  ]), [
    { kind: 'folder', name: 'cache', path: 'cache', children: [{ kind: 'key', name: 'item', key: 'cache:item', type: 'hash', ttl: 0 }] },
    { kind: 'folder', name: 'user', path: 'user', children: [{
      kind: 'folder', name: '42', path: 'user:42', children: [
        { kind: 'key', name: 'name', key: 'user:42:name', type: 'string', ttl: 15 },
        { kind: 'key', name: 'roles', key: 'user:42:roles', type: 'set', ttl: -1 }
      ]
    }] }
  ])
})

test('Redis strings display valid JSON as pretty text and retain ordinary text', () => {
  assert.deepEqual(formatRedisString('{"n":1}'), { text: '{\n  "n": 1\n}', json: true })
  assert.deepEqual(formatRedisString('plain value'), { text: 'plain value', json: false })
})

test('Redis key viewers return fields, list indexes, set members, scores and stream entries', async () => {
  const string = await inspectRedisKey(fakeRedis('string', { get: async () => '{"ok":true}', strlen: async () => 11 }), 0, 's', undefined, 0, 2)
  assert.equal(string.jsonValue, '{\n  "ok": true\n}')
  assert.equal(string.length, 11)
  assert.equal(string.memoryBytes, 96)
  assert.equal(string.ttl, 30)

  const hash = await inspectRedisKey(fakeRedis('hash', { hlen: async () => 2, hscan: async () => ['0', ['name', 'Ada']] }), 0, 'h', undefined, 0, 2)
  assert.deepEqual(hash.rows, [['name', 'Ada']])
  assert.equal(hash.length, 2)

  const list = await inspectRedisKey(fakeRedis('list', { llen: async () => 4, lrange: async () => ['b', 'c'] }), 0, 'l', undefined, 1, 2)
  assert.deepEqual(list.rows, [[1, 'b'], [2, 'c']])
  assert.equal(list.hasMore, true)

  const set = await inspectRedisKey(fakeRedis('set', { scard: async () => 1, sscan: async () => ['0', ['blue']] }), 0, 'set', undefined, 0, 2)
  assert.deepEqual(set.rows, [['blue']])

  const zset = await inspectRedisKey(fakeRedis('zset', { zcard: async () => 1, zrange: async () => ['blue', '1.5'] }), 0, 'z', undefined, 0, 2)
  assert.deepEqual(zset.rows, [['blue', 1.5]])

  const stream = await inspectRedisKey(fakeRedis('stream', { xlen: async () => 2, xrange: async () => [['1-0', ['event', 'created']]] }), 0, 'events', undefined, 0, 1)
  assert.deepEqual(stream.rows, [['1-0', '{"event":"created"}']])
  assert.equal(stream.nextCursor, '1-0')
})

test('Redis read-only allowlist separates reads from commands needing confirmation', () => {
  const get = parseRedisCommand('GET key')
  const del = parseRedisCommand('DEL key')
  assert.equal(isRedisReadCommand(get), true)
  assert.equal(redisCommandRequiresConfirmation(get), false)
  assert.equal(isRedisReadCommand(del), false)
  assert.equal(redisCommandRequiresConfirmation(del), true)
  assert.equal(redisCommandRequiresConfirmation(parseRedisCommand('FLUSHALL')), true)
  assert.equal(isRedisReadCommand(parseRedisCommand('KEYS *')), false)
})

test('Mongo parser accepts relaxed EJSON find, sort, projection and limit without eval', async () => {
  assert.deepEqual(await parseMongoStatement('db.users.find({"age":{"$gte":18}}, {"name":1}).sort({"age":-1}).limit(25)'), {
    kind: 'find', collection: 'users', filter: { age: { $gte: 18 } }, projection: { name: 1 }, sort: { age: -1 }, limit: 25
  })
  assert.deepEqual(await parseMongoStatement('show collections'), { kind: 'show-collections' })
  assert.deepEqual(await parseMongoStatement('db.users.aggregate([{"$match":{"active":true}}])'), {
    kind: 'aggregate', collection: 'users', pipeline: [{ $match: { active: true } }]
  })
  await assert.rejects(parseMongoStatement('db.users.find({}).map(x => x)'), /Unsupported Mongo cursor method/)
  await assert.rejects(parseMongoStatement('db.users.find({$where:"return true"})'), /Server-side JavaScript/)
})

test('Mongo parser accepts shell-style keys, single quotes, ObjectId and ISODate without eval', async () => {
  const statement = await parseMongoStatement(`db.orders.find({ total: { $gt: 10 }, status: 'paid', "a b": 1, note: 'it\\'s "x"', when: { $lt: ISODate('2026-01-01T00:00:00Z') } }).sort({ createdAt: -1 })`) as Record<string, any>
  assert.equal(statement.filter.total.$gt, 10)
  assert.equal(statement.filter.status, 'paid')
  assert.equal(statement.filter['a b'], 1)
  assert.equal(statement.filter.note, `it's "x"`)
  assert.ok(statement.filter.when.$lt instanceof Date)
  assert.deepEqual(statement.sort, { createdAt: -1 })
  const byId = await parseMongoEjson(`{ _id: ObjectId("507f1f77bcf86cd799439011"), url: 'http://x:1' }`) as Record<string, unknown>
  assert.ok(byId._id instanceof ObjectId)
  assert.equal(byId.url, 'http://x:1')
  await assert.rejects(parseMongoEjson('{ a: Function("x") }'), /valid relaxed EJSON/)
})

test('Mongo EJSON preserves BSON values and identifies write statements', async () => {
  const value = await parseMongoEjson('{"_id":{"$oid":"507f1f77bcf86cd799439011"},"large":{"$numberLong":"9007199254740993"}}') as Record<string, unknown>
  assert.ok(value._id instanceof ObjectId)
  assert.ok(value.large instanceof Long)
  const find = await parseMongoStatement('db.items.find({})')
  const insert = await parseMongoStatement('db.items.insertOne({"name":"new"})')
  const aggregateOut = await parseMongoStatement('db.items.aggregate([{"$out":"backup"}])')
  assert.equal(mongoCommandIsReadOnly(find), true)
  assert.equal(mongoStatementRequiresConfirmation(find), false)
  assert.equal(mongoCommandIsReadOnly(insert), false)
  assert.equal(mongoStatementRequiresConfirmation(insert), true)
  assert.equal(mongoCommandIsReadOnly(aggregateOut), false)
  assert.equal(mongoStatementRequiresConfirmation(aggregateOut), true)
})

test('Mongo URI credentials are separated from the shared connection string', () => {
  assert.deepEqual(sanitizeMongoUri('mongodb://ada:p%40ss@db.example:27017/app?retryWrites=true'), {
    connectionString: 'mongodb://db.example:27017/app?retryWrites=true', username: 'ada', password: 'p@ss'
  })
  assert.deepEqual(sanitizeMongoUri('mongodb+srv://cluster.example/app'), {
    connectionString: 'mongodb+srv://cluster.example/app'
  })
})
