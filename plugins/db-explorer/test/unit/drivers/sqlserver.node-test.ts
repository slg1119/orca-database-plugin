import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TableQuery } from '../../../src/worker/drivers/driver.ts'
import sqlserver from '../../../src/worker/drivers/sqlserver.ts'
import { countSql, pageSql, quoteIdent, setSchemaSql } from '../../../src/worker/drivers/sqlserver/sql.ts'
import { connectionError, describeError } from '../../../src/worker/drivers/sqlserver/errors.ts'
import { columnType, toRawValue } from '../../../src/worker/drivers/sqlserver/values.ts'
import { connectionConfig } from '../../../src/worker/drivers/sqlserver/session.ts'
import type { ResolvedTarget } from '../../../src/worker/drivers/driver.ts'

const base: TableQuery = {
  schema: 'odd]schema', table: 'order',
  columns: [{ name: 'id', type: 'INT' }, { name: 'label', type: 'NVARCHAR(80)' }],
  sort: [], filters: []
}

function target(overrides: Partial<ResolvedTarget> = {}): ResolvedTarget {
  return {
    host: '127.0.0.1', originalHost: 'db.example.test', port: 51433, database: 'dbx',
    user: 'dbx', password: 'secret', tls: { mode: 'disable' }, readOnly: false,
    connectTimeoutMs: 1000, purpose: 'console', ...overrides
  }
}

test('SQL Server driver quotes brackets and selects a schema for the editor', () => {
  assert.equal(sqlserver.id, 'sqlserver')
  assert.equal(sqlserver.defaultPort, 1433)
  assert.equal(quoteIdent('a]b'), '[a]]b]')
  assert.equal(setSchemaSql("sales'west"), "EXEC sys.sp_set_session_context @key=N'dbx_schema', @value=N'sales''west'")
})

test('SQL Server page and count SQL bind filters and use OFFSET/FETCH', () => {
  const query: TableQuery = {
    ...base,
    filters: [
      { column: 'id', filter: { op: 'ge', value: '10' } },
      { column: 'label', filter: { op: 'contains', value: 'a%_[b' } }
    ],
    search: 'xy', where: 'id < 100', sort: [{ column: 'id', dir: 'desc' }]
  }
  const predicate = ' FROM [odd]]schema].[order] WHERE [id] >= @p1 AND UPPER(CONVERT(nvarchar(max), [label])) LIKE UPPER(@p2) ESCAPE \'!\' AND (UPPER(CONVERT(nvarchar(max), [id])) LIKE UPPER(@p3) ESCAPE \'!\' OR UPPER(CONVERT(nvarchar(max), [label])) LIKE UPPER(@p3) ESCAPE \'!\') AND (id < 100)'
  assert.deepEqual(countSql(query), {
    sql: 'SELECT COUNT_BIG(*)' + predicate,
    params: ['10', '%a!%!_![b%', '%xy%']
  })
  assert.deepEqual(pageSql({ ...query, offset: 20, limit: 5 }), {
    sql: 'SELECT *' + predicate + ' ORDER BY [id] DESC OFFSET @p4 ROWS FETCH NEXT @p5 ROWS ONLY',
    params: ['10', '%a!%!_![b%', '%xy%', 20, 5]
  })
  assert.deepEqual(pageSql({ ...base, offset: 0, limit: 200 }), {
    sql: 'SELECT * FROM [odd]]schema].[order] ORDER BY (SELECT 0) OFFSET @p1 ROWS FETCH NEXT @p2 ROWS ONLY',
    params: [0, 200]
  })
})

test('SQL Server maps auth, network, TLS, and cancellation errors without inventing positions', () => {
  assert.equal(describeError({ number: 18456, message: 'Login failed' }).code, 'auth_failed')
  assert.equal(describeError({ code: 'ECANCEL', message: 'Request canceled' }).code, 'cancelled')
  assert.equal(describeError({ code: 'ECONNREFUSED', message: 'connection failed', address: '127.0.0.1', port: 51433 }).code, 'network')
  assert.equal(describeError({ code: 'CERT_HAS_EXPIRED', message: 'certificate expired' }).code, 'tls')
  assert.equal(describeError({ number: 102, message: 'Incorrect syntax near SELECT' }).position, undefined)
  const safe = connectionError({ number: 18456, message: 'Login secret failed' }, target())
  assert.doesNotMatch(safe.message, /secret/)
})

test('SQL Server value mapping retains large exact values, binary, and temporal text', () => {
  assert.equal(toRawValue(9007199254740993n), '9007199254740993')
  assert.equal(toRawValue('12345678901234567890.1234', 'Decimal'), '12345678901234567890.1234')
  assert.equal(toRawValue(new Date('2026-12-04T01:02:03.456Z'), 'DateTime2'), '2026-12-04 01:02:03.456')
  assert.equal(toRawValue(new Date('2026-12-04T00:00:00.000Z'), 'Date'), '2026-12-04')
  const bytes = toRawValue(Buffer.from([0, 255]))
  assert.ok(bytes instanceof Uint8Array)
  assert.deepEqual(bytes, new Uint8Array([0, 255]))
  assert.equal(columnType({ type: { name: 'nvarchar' }, dataLength: 160 }), 'NVARCHAR(80)')
  assert.equal(columnType({ type: { name: 'decimal' }, precision: 20, scale: 5 }), 'DECIMAL(20,5)')
})

test('SQL Server connection settings map encryption, CA, and read-only intent', () => {
  const disabled = connectionConfig(target())
  assert.ok(disabled.options)
  assert.equal(disabled.options.encrypt, false)
  const required = connectionConfig(target({ tls: { mode: 'require' }, readOnly: true }))
  assert.ok(required.options)
  assert.equal(required.options.encrypt, true)
  assert.equal(required.options.trustServerCertificate, true)
  assert.equal(required.options.readOnlyIntent, true)
  const verified = connectionConfig(target({ tls: { mode: 'verify-full', ca: 'pem' } }))
  assert.ok(verified.options)
  assert.equal(verified.options.encrypt, true)
  assert.equal(verified.options.trustServerCertificate, false)
  assert.deepEqual(verified.options.cryptoCredentialsDetails, { ca: 'pem' })
})
