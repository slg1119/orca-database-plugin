import assert from 'node:assert/strict'
import { test } from 'node:test'
import { changeDriver, validateConnection } from '../../../../src/editor/connection/form-model.ts'
import type { ConnectionConfig } from '../../../../src/shared/model.ts'

const server: ConnectionConfig = {
  id: 'c-server', name: 'Server', driver: 'postgres', host: 'db.local', port: 5432, database: 'app'
}

test('switching to SQLite removes network settings and requires a file path', () => {
  const sqlite = changeDriver(server, 'sqlite')
  assert.equal(sqlite.driver, 'sqlite')
  assert.equal(sqlite.file, '')
  assert.equal(sqlite.host, undefined)
  assert.equal(sqlite.port, undefined)
  assert.deepEqual(validateConnection(sqlite), { database: 'Database file is required' })
  assert.deepEqual(validateConnection({ ...sqlite, file: ':memory:' }), {})
})

test('switching back to a server restores a host and default port', () => {
  const sqlite = changeDriver(server, 'sqlite')
  const postgres = changeDriver(sqlite, 'postgres')
  assert.equal(postgres.host, 'localhost')
  assert.equal(postgres.port, 5432)
  assert.equal(postgres.file, undefined)
  assert.deepEqual(validateConnection(postgres), {})
})
