import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import type { ConnectionConfig } from '../../src/shared/model.ts'
import type { ResolvedTarget } from '../../src/worker/drivers/driver.ts'
import { openMongo } from '../../src/worker/nosql/mongodb-driver.ts'

const host = process.env.MONGODB_HOST ?? '127.0.0.1'
const port = Number(process.env.MONGODB_PORT ?? '57017')
const target: ResolvedTarget = {
  host, originalHost: host, port, database: 'dbx_nosql_it', user: undefined, password: undefined,
  tls: { mode: 'disable' }, readOnly: false, connectTimeoutMs: 4000, purpose: 'console'
}
const conn: ConnectionConfig = {
  id: 'mongo-it', name: 'MongoDB integration', driver: 'mongodb', host, port, database: target.database,
  readOnly: false, mongodb: { connectionString: `mongodb://${host}:${port}/dbx_nosql_it` }
}
let connection: Awaited<ReturnType<typeof openMongo>>

describe('MongoDB real database', { skip: process.env.DB_IT !== '1' }, () => {
  before(async () => {
    connection = await openMongo(target, conn)
    await connection.db().collection('sample').deleteMany({})
    await connection.db().collection('sample').insertMany([{ name: 'Ada', active: true }, { name: 'Grace', active: false }])
  })
  after(async () => {
    if (connection) {
      await connection.db().collection('sample').drop().catch(() => {})
      await connection.close()
    }
  })
  test('connects with a URI, lists databases and reads collection documents', async () => {
    assert.match(connection.serverVersion, /^\d+\./)
    const databases = await connection.client.db('admin').admin().listDatabases({ nameOnly: true })
    assert.ok(databases.databases.some(database => database.name === 'dbx_nosql_it'))
    const documents = await connection.db().collection('sample').find({ active: true }).toArray()
    assert.equal(documents.length, 1)
    assert.equal(documents[0]?.name, 'Ada')
    assert.equal(await connection.db().collection('sample').countDocuments({}), 2)
  })
})
