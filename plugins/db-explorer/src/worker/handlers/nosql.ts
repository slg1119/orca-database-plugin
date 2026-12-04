import type { Document } from 'mongodb'
import type { Cell, Column, ConnectionConfig, RawValue } from '../../shared/model.ts'
import type { MongoCollectionInfo, NoSqlGridAnswer, RedisDatabaseInfo, RedisKeyInfo, RedisKeyView } from '../../shared/protocol.ts'
import { appError, LIMITS } from '../../shared/protocol.ts'
import { formatRedisString, isRedisReadCommand, parseRedisCommand, redisCommandRequiresConfirmation } from '../../shared/nosql/redis.ts'
import { mongoCommandIsReadOnly, mongoStatementRequiresConfirmation, parseMongoEjson, parseMongoStatement } from '../../shared/nosql/mongodb.ts'
import type { MongoConnection } from '../nosql/mongodb-driver.ts'
import type { RedisConnection } from '../nosql/redis-driver.ts'
import type { NoSqlDriver } from '../nosql/driver.ts'
import { loadNoSqlDriver } from '../drivers/index.ts'
import { buildExportAsync } from '../exports.ts'
import type { WorkerContext } from './context.ts'

const MAX_PAGE = LIMITS.pageRows
const TEXT_LIMIT = LIMITS.truncateTextChars

function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw appError('invalid', `${label} is required`)
  return value
}

function requireNoSqlConn(value: unknown, driver?: 'redis' | 'mongodb'): ConnectionConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw appError('invalid', 'Connection is required')
  const conn = value as ConnectionConfig
  if (!conn.id || !conn.name || (conn.driver !== 'redis' && conn.driver !== 'mongodb') || (driver && conn.driver !== driver)) {
    throw appError('invalid', 'NoSQL connection settings are incomplete')
  }
  if (!conn.host && !(conn.driver === 'mongodb' && conn.mongodb?.connectionString)) throw appError('invalid', 'Host is required')
  if (conn.driver === 'mongodb' && conn.mongodb?.connectionString && conn.ssh) throw appError('invalid', 'Use host and port to connect through an SSH tunnel')
  if (!Number.isInteger(conn.port) || conn.port! < 1 || conn.port! > 65535) throw appError('invalid', 'Port is invalid')
  return conn
}

function driverFailure(driver: NoSqlDriver, error: unknown, hasPassword: boolean): Error {
  if (error && typeof error === 'object' && (error as { code?: unknown }).code === 'action_failed') return error as Error
  const info = driver.describeError(error)
  if (info.code === 'auth_failed' && !hasPassword) return appError('needs_password', 'Enter the database password and try again')
  return appError(info.code, info.message)
}

async function withNoSql<T>(
  context: WorkerContext,
  conn: ConnectionConfig,
  work: (connection: RedisConnection | MongoConnection, driver: NoSqlDriver) => Promise<T>
): Promise<T> {
  return context.sessions.withTarget(conn, 'console', async (target, credentials) => {
    const driver = await loadNoSqlDriver(conn.driver as 'redis' | 'mongodb')
    let connection: RedisConnection | MongoConnection | undefined
    try {
      connection = await driver.open(target, conn)
      return await work(connection, driver)
    } catch (error) {
      throw driverFailure(driver, error, credentials.hasPassword)
    } finally {
      if (connection) await connection.close().catch(() => {})
    }
  })
}

function cell(value: unknown): Cell {
  if (value === null || value === undefined) return null
  if (typeof value === 'boolean' || typeof value === 'number') return value
  let text: string
  if (typeof value === 'string') text = value
  else {
    try { text = JSON.stringify(value) ?? String(value) }
    catch { text = String(value) }
  }
  return text.length > TEXT_LIMIT
    ? { t: 'trunc', text: text.slice(0, TEXT_LIMIT), length: text.length }
    : text
}

function databaseIndex(value: unknown): number {
  const index = Number(value)
  if (!Number.isInteger(index) || index < 0 || index > 15) throw appError('invalid', 'Redis database index must be from 0 to 15')
  return index
}

function pageCount(value: unknown, fallback = MAX_PAGE): number {
  const count = Number(value ?? fallback)
  if (!Number.isInteger(count) || count < 1 || count > MAX_PAGE) throw appError('invalid', `Page size must be from 1 to ${MAX_PAGE}`)
  return count
}

function pageOffset(value: unknown): number {
  const offset = Number(value ?? 0)
  if (!Number.isSafeInteger(offset) || offset < 0) throw appError('invalid', 'Page offset must be a non-negative integer')
  return offset
}

function parseKeyspace(info: string): RedisDatabaseInfo[] {
  const databases: RedisDatabaseInfo[] = []
  for (const line of info.split(/\r?\n/)) {
    const match = /^db(\d+):(.+)$/.exec(line)
    if (!match) continue
    const fields = Object.fromEntries(match[2]!.split(',').map(part => {
      const [key, value] = part.split('=')
      return [key, Number(value)]
    }))
    databases.push({ index: Number(match[1]), keys: Number(fields.keys ?? 0), expires: Number(fields.expires ?? 0) })
  }
  return databases.sort((a, b) => a.index - b.index)
}

function infoForKey(info: { key: string; type: string; ttl: number }): RedisKeyInfo {
  return { key: info.key, type: info.type, ttl: info.ttl }
}

export async function inspectRedisKey(
  connection: RedisConnection,
  database: number,
  key: string,
  cursor: string | undefined,
  offset: number,
  count: number
): Promise<RedisKeyView> {
  await connection.select(database)
  const client = connection.client
  const type = await client.type(key)
  const ttl = Number(await client.ttl(key))
  let length: number | null = null
  let memoryBytes: number | null = null
  try { const memory = await client.call('MEMORY', 'USAGE', key); memoryBytes = memory == null ? null : Number(memory) } catch { /* MEMORY is not available on every Redis service. */ }

  let columns: Column[] = []
  let rows: Cell[][] = []
  let textValue: string | null = null
  let jsonValue: string | null = null
  let nextCursor: string | null = null
  let hasMore = false
  if (type === 'string') {
    const value = await client.get(key)
    textValue = value
    if (value !== null) {
      const formatted = formatRedisString(value)
      if (formatted.json) jsonValue = formatted.text
      length = Number(await client.strlen(key))
    }
  } else if (type === 'hash') {
    length = Number(await client.hlen(key))
    const [next, values] = await client.hscan(key, cursor ?? '0', 'COUNT', String(count))
    nextCursor = next === '0' ? null : next
    hasMore = nextCursor !== null
    columns = [{ name: 'Field', type: 'text' }, { name: 'Value', type: 'text' }]
    for (let index = 0; index < values.length; index += 2) rows.push([cell(values[index]), cell(values[index + 1])])
  } else if (type === 'list') {
    length = Number(await client.llen(key))
    const start = offset
    const values = await client.lrange(key, start, start + count - 1)
    columns = [{ name: 'Index', type: 'integer' }, { name: 'Value', type: 'text' }]
    rows = values.map((value, index) => [start + index, cell(value)])
    hasMore = start + values.length < length
  } else if (type === 'set') {
    length = Number(await client.scard(key))
    const [next, values] = await client.sscan(key, cursor ?? '0', 'COUNT', String(count))
    nextCursor = next === '0' ? null : next
    hasMore = nextCursor !== null
    columns = [{ name: 'Member', type: 'text' }]
    rows = values.map(value => [cell(value)])
  } else if (type === 'zset') {
    length = Number(await client.zcard(key))
    const start = offset
    const values = await client.zrange(key, start, start + count - 1, 'WITHSCORES')
    columns = [{ name: 'Member', type: 'text' }, { name: 'Score', type: 'number' }]
    for (let index = 0; index < values.length; index += 2) rows.push([cell(values[index]), cell(Number(values[index + 1]))])
    hasMore = start + rows.length < length
  } else if (type === 'stream') {
    length = Number(await client.xlen(key))
    const start = cursor ? `(${cursor}` : '-'
    const values = await client.xrange(key, start, '+', 'COUNT', count) as [string, string[]][]
    columns = [{ name: 'ID', type: 'stream-id' }, { name: 'Fields', type: 'json' }]
    rows = values.map(([id, fields]) => [cell(id), cell(Object.fromEntries(Array.from({ length: Math.floor(fields.length / 2) }, (_, index) => [fields[index * 2], fields[index * 2 + 1]])))])
    if (values.length === count) {
      nextCursor = values.at(-1)?.[0] ?? null
      hasMore = true
    }
  }
  return { type, ttl, length, memoryBytes, textValue, jsonValue, columns, rows, nextCursor, hasMore }
}

async function objectInput(source: string | undefined, label: string): Promise<Record<string, unknown>> {
  if (!source?.trim()) return {}
  const value = await parseMongoEjson(source, label)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw appError('invalid', `${label} must be an object`)
  return value as Record<string, unknown>
}

function bsonText(value: unknown): string {
  try { return JSON.stringify(value, null, 2) ?? String(value) }
  catch { return String(value) }
}

function mongoColumns(documents: readonly Record<string, unknown>[]): Column[] {
  const names = [...new Set(documents.flatMap(document => Object.keys(document)))]
  return names.map(name => {
    const value = documents.find(document => name in document)?.[name]
    const type = value === null ? 'null' : Array.isArray(value) ? 'array' : value instanceof Date ? 'date' : typeof value === 'object' ? 'document' : typeof value
    return { name, type }
  })
}

function requestedMongoColumns(value: unknown): Column[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || value.length > 1000) throw appError('invalid', 'MongoDB column list is invalid')
  const seen = new Set<string>()
  return value.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw appError('invalid', 'MongoDB column list is invalid')
    const candidate = item as { name?: unknown; type?: unknown }
    if (typeof candidate.name !== 'string' || !candidate.name || candidate.name.length > 1024 || seen.has(candidate.name) || typeof candidate.type !== 'string' || candidate.type.length > 128) {
      throw appError('invalid', 'MongoDB column list is invalid')
    }
    seen.add(candidate.name)
    return { name: candidate.name, type: candidate.type }
  })
}

function mongoRows(columns: Column[], documents: readonly Record<string, unknown>[]): Cell[][] {
  return documents.map(document => columns.map(column => {
    const value = document[column.name]
    if (value !== null && typeof value === 'object') return cell(bsonText(value))
    return cell(value)
  }))
}

function mongoDocuments(answer: unknown): Record<string, unknown>[] {
  if (Array.isArray(answer)) return answer.filter((item): item is Record<string, unknown> => typeof item === 'object' && item !== null && !Array.isArray(item))
  if (typeof answer === 'object' && answer !== null) return [answer as Record<string, unknown>]
  return []
}

function gridForValue(value: unknown, summary: string): NoSqlGridAnswer {
  const documents = mongoDocuments(value)
  if (documents.length) {
    const columns = mongoColumns(documents)
    return { columns, rows: mongoRows(columns, documents), summary }
  }
  if (Array.isArray(value)) {
    const columns = [{ name: 'Value', type: 'json' }]
    return { columns, rows: value.map(item => [cell(item)]), summary }
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
    const columns = [{ name: 'Field', type: 'text' }, { name: 'Value', type: 'json' }]
    return { columns, rows: entries.map(([key, item]) => [cell(key), cell(item)]), summary }
  }
  return { columns: [{ name: 'Result', type: typeof value }], rows: [[cell(value)]], summary }
}

function mongoCollection(connection: MongoConnection, database: string, collection: string) {
  return connection.db(database || 'test').collection(collection)
}

async function executeMongoStatement(connection: MongoConnection, database: string, source: string, readOnly: boolean, confirmed: boolean): Promise<NoSqlGridAnswer> {
  const statement = await parseMongoStatement(source)
  const requiresConfirmation = mongoStatementRequiresConfirmation(statement)
  if (readOnly && !mongoCommandIsReadOnly(statement)) throw appError('read_only', 'This MongoDB command is blocked on a read-only connection')
  if (requiresConfirmation && !confirmed) throw appError('confirm_required', 'This MongoDB statement can change or remove data')
  const db = connection.db(database || 'test')
  if (statement.kind === 'show-collections') {
    const rows = await db.listCollections({}, { nameOnly: true }).toArray()
    return { columns: [{ name: 'Collection', type: 'text' }], rows: rows.map(item => [cell(item.name)]), summary: `${rows.length} collections` }
  }
  if (statement.kind === 'runCommand') return gridForValue(await db.command(statement.command as Document), 'Command completed')
  const collection = db.collection(statement.collection)
  if (statement.kind === 'find' || statement.kind === 'findOne') {
    const limit = statement.kind === 'findOne' ? 1 : Math.min(statement.limit ?? 500, 5000)
    const documents = await collection.find(statement.filter, statement.projection ? { projection: statement.projection } : {}).sort((statement.sort ?? {}) as never).limit(limit).toArray()
    const columns = mongoColumns(documents)
    return { columns, rows: mongoRows(columns, documents), summary: `${documents.length} ${documents.length === 1 ? "document" : "documents"}` }
  }
  if (statement.kind === 'aggregate') {
    const documents = await collection.aggregate(statement.pipeline as Document[], { maxTimeMS: 30_000 }).limit(5000).toArray()
    const plain = documents.map(value => value as Record<string, unknown>)
    const columns = mongoColumns(plain)
    return { columns, rows: mongoRows(columns, plain), summary: `${plain.length} ${plain.length === 1 ? "document" : "documents"}` }
  }
  if (statement.kind === 'countDocuments') return gridForValue(await collection.countDocuments(statement.filter), 'Count')
  if (statement.kind === 'distinct') return gridForValue(await collection.distinct(statement.field, statement.filter), 'Distinct values')
  if (statement.kind === 'insertOne') {
    const result = await collection.insertOne(statement.document as Document)
    return gridForValue({ acknowledged: result.acknowledged, insertedId: result.insertedId }, 'Document inserted')
  }
  if (statement.kind === 'updateMany') {
    const result = await collection.updateMany(statement.filter, statement.update as Document)
    return gridForValue({ matchedCount: result.matchedCount, modifiedCount: result.modifiedCount }, 'Documents updated')
  }
  if (statement.kind === 'deleteMany') {
    const result = await collection.deleteMany(statement.filter)
    return gridForValue({ deletedCount: result.deletedCount }, 'Documents deleted')
  }
  await collection.drop()
  return { columns: [{ name: 'Result', type: 'text' }], rows: [[cell('Collection dropped')]], summary: 'Collection dropped' }
}

async function* mongoExportRows(
  connection: MongoConnection,
  database: string,
  collectionName: string,
  filter: Record<string, unknown>,
  sort: Record<string, unknown>,
  projection: Record<string, unknown>,
  format: 'json' | 'csv'
): AsyncGenerator<RawValue[]> {
  const cursor = mongoCollection(connection, database, collectionName)
    .find(filter, { ...(Object.keys(projection).length ? { projection } : {}) })
    .sort(sort as never).limit(LIMITS.exportMaxRows + 1)
  try {
    for await (const document of cursor) {
      const plain = document as Record<string, unknown>
      if (format === 'json') yield [bsonText(plain)]
      else yield Object.values(plain).map(value => value === null || ['string', 'number', 'boolean'].includes(typeof value) ? value as RawValue : bsonText(value))
    }
  } finally {
    await cursor.close().catch(() => {})
  }
}

async function mongoCsvColumns(
  connection: MongoConnection,
  database: string,
  collectionName: string,
  filter: Record<string, unknown>,
  sort: Record<string, unknown>,
  projection: Record<string, unknown>
): Promise<Column[]> {
  const cursor = mongoCollection(connection, database, collectionName)
    .find(filter, { ...(Object.keys(projection).length ? { projection } : {}) })
    .sort(sort as never).limit(LIMITS.exportMaxRows)
  const names = new Set<string>()
  try {
    for await (const document of cursor) {
      for (const name of Object.keys(document)) names.add(name)
    }
  } finally {
    await cursor.close().catch(() => {})
  }
  return [...names].map(name => ({ name, type: 'value' }))
}

async function* mongoCsvExportRows(
  connection: MongoConnection,
  database: string,
  collectionName: string,
  filter: Record<string, unknown>,
  sort: Record<string, unknown>,
  projection: Record<string, unknown>,
  columns: Column[]
): AsyncGenerator<RawValue[]> {
  const cursor = mongoCollection(connection, database, collectionName)
    .find(filter, { ...(Object.keys(projection).length ? { projection } : {}) })
    .sort(sort as never).limit(LIMITS.exportMaxRows + 1)
  try {
    for await (const document of cursor) {
      const plain = document as Record<string, unknown>
      yield columns.map(column => {
        const value = plain[column.name]
        return (value !== null && typeof value === 'object' ? bsonText(value) : value ?? null) as RawValue
      })
    }
  } finally {
    await cursor.close().catch(() => {})
  }
}

export function registerNoSqlHandlers(context: WorkerContext): void {
  const { orca } = context
  orca.panels.handle('redis.test', async input => {
    const conn = requireNoSqlConn(input?.conn, 'redis')
    const started = Date.now()
    return withNoSql(context, conn, async connection => ({ serverVersion: connection.serverVersion, latencyMs: Math.max(0, Date.now() - started) }))
  })
  orca.panels.handle('redis.databases', async input => {
    const conn = requireNoSqlConn(input?.conn, 'redis')
    return withNoSql(context, conn, async connection => {
      const redis = connection as RedisConnection
      const info = await redis.client.info('keyspace')
      return { databases: parseKeyspace(info) }
    })
  })
  orca.panels.handle('redis.keys', async input => {
    const conn = requireNoSqlConn(input?.conn, 'redis')
    const index = databaseIndex(input.databaseIndex)
    const pattern = typeof input.pattern === 'string' && input.pattern.trim() ? input.pattern.trim() : '*'
    if (pattern.length > 256) throw appError('invalid', 'Redis key pattern is too long')
    const count = pageCount(input.count)
    const cursor = typeof input.cursor === 'string' ? input.cursor : '0'
    return withNoSql(context, conn, async connection => {
      const redis = connection as RedisConnection
      await redis.select(index)
      const [next, keys] = await redis.client.scan(cursor, 'MATCH', pattern, 'COUNT', String(count))
      const pipeline = redis.client.pipeline()
      for (const key of keys) pipeline.type(key).ttl(key)
      const metadata = await pipeline.exec() ?? []
      const values: RedisKeyInfo[] = keys.map((key, position) => ({
        key,
        type: String(metadata[position * 2]?.[1] ?? 'unknown'),
        ttl: Number(metadata[position * 2 + 1]?.[1] ?? -2)
      }))
      return { keys: values.map(infoForKey), nextCursor: next === '0' ? null : next }
    })
  })
  orca.panels.handle('redis.key', async input => {
    const conn = requireNoSqlConn(input?.conn, 'redis')
    const index = databaseIndex(input.databaseIndex)
    const key = requiredText(input.key, 'Key')
    const cursor = typeof input.cursor === 'string' ? input.cursor : undefined
    return withNoSql(context, conn, connection => inspectRedisKey(connection as RedisConnection, index, key, cursor, pageOffset(input.offset), pageCount(input.count)))
  })
  orca.panels.handle('redis.command', async input => {
    const conn = requireNoSqlConn(input?.conn, 'redis')
    const command = parseRedisCommand(requiredText(input.command, 'Command'))
    const readCommand = isRedisReadCommand(command)
    if (conn.readOnly && !readCommand) throw appError('read_only', 'This Redis command is blocked on a read-only connection')
    if (!readCommand && !command.name) throw appError('invalid', 'Redis command is not supported')
    if (redisCommandRequiresConfirmation(command) && !input.confirmed) throw appError('confirm_required', `Confirm Redis ${command.name} before continuing`)
    return withNoSql(context, conn, async connection => {
      const redis = connection as RedisConnection
      const value = await redis.client.call(command.name, ...command.args)
      const values = Array.isArray(value) ? value : [value]
      const columns = [{ name: 'Result', type: 'text' }]
      const rows = values.map(item => [cell(item)])
      return { columns, rows, summary: `${command.name} completed` }
    })
  })

  orca.panels.handle('mongo.test', async input => {
    const conn = requireNoSqlConn(input?.conn, 'mongodb')
    const started = Date.now()
    return withNoSql(context, conn, async connection => ({ serverVersion: connection.serverVersion, latencyMs: Math.max(0, Date.now() - started) }))
  })
  orca.panels.handle('mongo.databases', async input => {
    const conn = requireNoSqlConn(input?.conn, 'mongodb')
    return withNoSql(context, conn, async connection => {
      const result = await (connection as MongoConnection).client.db('admin').admin().listDatabases({ nameOnly: true })
      return { databases: result.databases.map(database => database.name).sort() }
    })
  })
  orca.panels.handle('mongo.collections', async input => {
    const conn = requireNoSqlConn(input?.conn, 'mongodb')
    const database = requiredText(input.database, 'Database')
    return withNoSql(context, conn, async connection => {
      const db = (connection as MongoConnection).db(database)
      const entries = await db.listCollections({}, { nameOnly: false }).toArray()
      const collections: MongoCollectionInfo[] = await Promise.all(entries.map(async entry => {
        const kind = entry.type === 'view' ? 'view' as const : 'collection' as const
        const count = kind === 'view' ? null : await db.collection(entry.name).estimatedDocumentCount().catch(() => null)
        return { name: entry.name, kind, count }
      }))
      return { collections: collections.sort((a, b) => a.name.localeCompare(b.name)) }
    })
  })
  orca.panels.handle('mongo.indexes', async input => {
    const conn = requireNoSqlConn(input?.conn, 'mongodb')
    const database = requiredText(input.database, 'Database')
    const collection = requiredText(input.collection, 'Collection')
    return withNoSql(context, conn, async connection => {
      const values = await mongoCollection(connection as MongoConnection, database, collection).listIndexes().toArray()
      return { indexes: values.map(index => JSON.parse(JSON.stringify(index)) as Record<string, unknown>) }
    })
  })
  orca.panels.handle('mongo.collection.page', async input => {
    const conn = requireNoSqlConn(input?.conn, 'mongodb')
    const database = requiredText(input.database, 'Database')
    const collection = requiredText(input.collection, 'Collection')
    const [filter, sort, projection] = await Promise.all([
      objectInput(input.filter, 'Filter'), objectInput(input.sort, 'Sort'), objectInput(input.projection, 'Projection')
    ])
    const requestedColumns = requestedMongoColumns(input.columns)
    const offset = pageOffset(input.offset)
    const count = pageCount(input.limit)
    return withNoSql(context, conn, async connection => {
      const source = mongoCollection(connection as MongoConnection, database, collection)
      const [total, documents] = await Promise.all([
        source.countDocuments(filter, { maxTimeMS: 30_000 }),
        source.find(filter, Object.keys(projection).length ? { projection } : {}).sort(sort as never).skip(offset).limit(count).toArray()
      ])
      const values = documents as Record<string, unknown>[]
      const columns = requestedColumns ?? mongoColumns(values)
      return {
        columns,
        rows: mongoRows(columns, values),
        count: total
      }
    })
  })
  orca.panels.handle('mongo.collection.document', async input => {
    const conn = requireNoSqlConn(input?.conn, 'mongodb')
    const database = requiredText(input.database, 'Database')
    const collection = requiredText(input.collection, 'Collection')
    const [filter, sort, projection] = await Promise.all([
      objectInput(input.filter, 'Filter'), objectInput(input.sort, 'Sort'), objectInput(input.projection, 'Projection')
    ])
    const offset = pageOffset(input.offset)
    return withNoSql(context, conn, async connection => {
      const value = await mongoCollection(connection as MongoConnection, database, collection)
        .find(filter, Object.keys(projection).length ? { projection } : {}).sort(sort as never).skip(offset).limit(1).next()
      if (!value) return { document: null }
      const text = bsonText(value)
      return { document: text.length > 100_000 ? `${text.slice(0, 100_000)}…` : text }
    })
  })
  orca.panels.handle('mongo.console', async input => {
    const conn = requireNoSqlConn(input?.conn, 'mongodb')
    const statement = requiredText(input.statement, 'Statement')
    const database = typeof input.database === 'string' && input.database ? input.database : conn.database
    const parsed = await parseMongoStatement(statement)
    if (conn.readOnly && !mongoCommandIsReadOnly(parsed)) throw appError('read_only', 'This MongoDB command is blocked on a read-only connection')
    if (mongoStatementRequiresConfirmation(parsed) && !input.confirmed) throw appError('confirm_required', 'This MongoDB statement can change or remove data')
    return withNoSql(context, conn, connection => executeMongoStatement(connection as MongoConnection, database ?? (connection as MongoConnection).db().databaseName, statement, Boolean(conn.readOnly), Boolean(input.confirmed)))
  })
  orca.panels.handle('mongo.export.start', async input => {
    const conn = requireNoSqlConn(input?.conn, 'mongodb')
    const database = requiredText(input.database, 'Database')
    const collection = requiredText(input.collection, 'Collection')
    if (input.format !== 'json' && input.format !== 'csv') throw appError('invalid', 'MongoDB export supports JSON and CSV')
    const [filter, sort, projection] = await Promise.all([
      objectInput(input.filter, 'Filter'), objectInput(input.sort, 'Sort'), objectInput(input.projection, 'Projection')
    ])
    const built = await withNoSql(context, conn, async connection => {
      if (input.format === 'csv') {
        const mongo = connection as MongoConnection
        const columns = await mongoCsvColumns(mongo, database, collection, filter, sort, projection)
        return buildExportAsync(columns, mongoCsvExportRows(mongo, database, collection, filter, sort, projection, columns), { format: 'csv', quoteIdent: name => name, maxRows: LIMITS.exportMaxRows, maxBytes: LIMITS.exportMaxBytes })
      }
      const chunks: string[] = []
      let count = 0
      let bytes = 2
      let truncated = false
      for await (const [document] of mongoExportRows(connection as MongoConnection, database, collection, filter, sort, projection, 'json')) {
        if (count >= LIMITS.exportMaxRows) { truncated = true; break }
        const value = String(document)
        const addition = Buffer.byteLength(value) + (count ? 2 : 0)
        if (bytes + addition > LIMITS.exportMaxBytes) { truncated = true; break }
        chunks.push(value)
        bytes += addition
        count += 1
      }
      return { text: `[\n${chunks.map(value => '  ' + value).join(',\n')}\n]\n`, rows: count, truncated }
    })
    const stored = context.exports.put(built.text, { rows: built.rows, truncated: built.truncated })
    return { ...stored, rows: built.rows, truncated: built.truncated }
  })
}
