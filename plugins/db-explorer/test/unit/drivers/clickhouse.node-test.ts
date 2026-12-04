import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TableQuery } from '../../../src/worker/drivers/driver.ts'
import clickhouse from '../../../src/worker/drivers/clickhouse.ts'
import { countSql, pageSql, quoteIdent, setSchemaSql, parameterType } from '../../../src/worker/drivers/clickhouse/sql.ts'
import { connectionError, describeError } from '../../../src/worker/drivers/clickhouse/errors.ts'
import { columnFromMetadata, toRawValue } from '../../../src/worker/drivers/clickhouse/values.ts'
import type { ResolvedTarget } from '../../../src/worker/drivers/driver.ts'

const base: TableQuery = {
  schema: 'analytics', table: 'order`detail',
  columns: [{ name: 'id', type: 'UInt64' }, { name: 'label', type: 'String' }],
  sort: [], filters: []
}

function target(overrides: Partial<ResolvedTarget> = {}): ResolvedTarget {
  return {
    host: '127.0.0.1', originalHost: 'db.example.test', port: 58123, database: 'default',
    user: 'dbx', password: 'secret', tls: { mode: 'disable' }, readOnly: false,
    connectTimeoutMs: 1000, purpose: 'console', ...overrides
  }
}

test('ClickHouse driver quotes backticks and maps database selection to USE', () => {
  assert.equal(clickhouse.id, 'clickhouse')
  assert.equal(clickhouse.defaultPort, 8123)
  assert.equal(quoteIdent('a`b'), '`a``b`')
  assert.equal(setSchemaSql('analytics'), 'USE `analytics`')
})

test('ClickHouse page and count SQL bind typed filters and page with LIMIT/OFFSET', () => {
  const query: TableQuery = {
    ...base,
    filters: [
      { column: 'id', filter: { op: 'ge', value: '10' } },
      { column: 'label', filter: { op: 'contains', value: 'a%_' } }
    ],
    search: 'xy', where: 'id < 100', sort: [{ column: 'id', dir: 'desc' }]
  }
  const predicate = ' FROM `analytics`.`order``detail` WHERE `id` >= {p1:UInt64} AND positionCaseInsensitive(toString(`label`), {p2:String}) > 0 AND (positionCaseInsensitive(toString(`id`), {p3:String}) > 0 OR positionCaseInsensitive(toString(`label`), {p3:String}) > 0) AND (id < 100)'
  assert.deepEqual(countSql(query), {
    sql: 'SELECT count()' + predicate,
    params: ['10', 'a%_', 'xy']
  })
  assert.deepEqual(pageSql({ ...query, offset: 20, limit: 5 }), {
    sql: 'SELECT *' + predicate + ' ORDER BY `id` DESC LIMIT {p4:UInt64} OFFSET {p5:UInt64}',
    params: ['10', 'a%_', 'xy', 5, 20]
  })
  assert.equal(parameterType('Nullable(LowCardinality(UInt64))'), 'UInt64')
  assert.equal(parameterType('Array(String)'), 'String')
})

test('ClickHouse maps typed values without losing large integer or decimal precision', () => {
  assert.equal(toRawValue('42', 'UInt32'), 42)
  assert.equal(toRawValue('9007199254740993', 'UInt64'), '9007199254740993')
  assert.equal(toRawValue('12345678901234.56789', 'Decimal(20,5)'), '12345678901234.56789')
  assert.equal(toRawValue('3', 'Decimal(20,5)'), '3.00000')
  assert.equal(toRawValue('2026-12-04 01:02:03.123456', "DateTime64(6, 'UTC')"), '2026-12-04 01:02:03.123456')
  assert.equal(toRawValue([1, 'x'], 'Array(String)'), '[1,"x"]')
  assert.equal(toRawValue({ k: 'v' }, 'Map(String, String)'), '{"k":"v"}')
  assert.deepEqual(columnFromMetadata({ name: 'id', type: 'Nullable(UInt64)' }), {
    name: 'id', type: 'Nullable(UInt64)', nullable: true, isPrimaryKey: false
  })
})

test('ClickHouse maps authentication, request cancellation, TLS, and server positions', () => {
  assert.equal(describeError({ message: 'Code: 516. Authentication failed' }).code, 'auth_failed')
  assert.equal(describeError({ code: 'AbortError', message: 'aborted' }).code, 'cancelled')
  assert.equal(describeError({ code: 'ECONNREFUSED', message: 'connection failed' }).code, 'network')
  assert.equal(describeError({ code: 'CERT_HAS_EXPIRED', message: 'certificate expired' }).code, 'tls')
  assert.deepEqual(describeError({ code: 'SYNTAX_ERROR', message: 'Syntax error at position 7' }), {
    code: 'driver', message: 'Syntax error at position 7 (SYNTAX_ERROR)', position: 6
  })
  assert.equal(describeError({ message: 'Syntax error at line 1, col 4' }).position, 3)
  const safe = connectionError({ message: 'password secret rejected' }, target())
  assert.doesNotMatch(safe.message, /secret/)
})
