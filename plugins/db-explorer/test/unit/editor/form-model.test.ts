import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ConnectionConfig } from '../../../src/shared/model.ts'
import { changeDriver, validateConnection } from '../../../src/editor/connection/form-model.ts'

const connection: ConnectionConfig = {
  id: 'c-test', name: 'db', driver: 'postgres', host: 'localhost', port: 5432,
  database: 'postgres', readOnly: false
}

test('switching drivers updates default ports and built-in databases', () => {
  assert.deepEqual(changeDriver(connection, 'sqlserver'), {
    ...connection, driver: 'sqlserver', port: 1433, database: 'master'
  })
  assert.deepEqual(changeDriver(connection, 'clickhouse'), {
    ...connection, driver: 'clickhouse', port: 8123, database: 'default'
  })
  assert.deepEqual(changeDriver({ ...connection, database: 'appdb' }, 'clickhouse'), {
    ...connection, driver: 'clickhouse', port: 8123, database: 'appdb'
  })
  assert.deepEqual(changeDriver({ ...connection, port: 5544 }, 'sqlserver'), {
    ...connection, driver: 'sqlserver', port: 5544, database: 'master'
  })
})

test('SQL Server and ClickHouse allow the server default database', () => {
  assert.deepEqual(validateConnection({ ...connection, driver: 'sqlserver', port: 1433, database: undefined }), {})
  assert.deepEqual(validateConnection({ ...connection, driver: 'clickhouse', port: 8123, database: undefined }), {})
})
