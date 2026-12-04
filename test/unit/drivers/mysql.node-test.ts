import { test } from 'node:test'
import assert from 'node:assert/strict'
import { quoteIdent, pageSql, countSql, setSchemaSql } from '../../../src/worker/drivers/mysql/sql.ts'
import type { TableQuery } from '../../../src/worker/drivers/driver.ts'
import type { ColumnFilter } from '../../../src/shared/model.ts'

const query: TableQuery = {
  schema: 'my-db',
  table: 'a`b',
  columns: [{ name: 'n', type: 'int' }, { name: 'label', type: 'varchar(50)' }],
  sort: [],
  filters: []
}

test('MySQL quotes identifiers and selects a database', () => {
  assert.equal(quoteIdent('a`b'), '`a``b`')
  assert.equal(setSchemaSql('my-db'), 'USE `my-db`')
})

test('page and count SQL use qualified names and bound paging values', () => {
  assert.deepEqual(pageSql({ ...query, offset: 20, limit: 5 }), {
    sql: 'SELECT * FROM `my-db`.`a``b` LIMIT ? OFFSET ?',
    params: [5, 20]
  })
  assert.deepEqual(countSql(query), {
    sql: 'SELECT COUNT(*) FROM `my-db`.`a``b`',
    params: []
  })
})

test('comparison and null filters use the appropriate operators', () => {
  const filters: [ColumnFilter, string, unknown[]][] = [
    [{ op: 'eq', value: '2' }, '= ?', ['2']],
    [{ op: 'ne', value: '2' }, '<> ?', ['2']],
    [{ op: 'gt', value: '2' }, '> ?', ['2']],
    [{ op: 'ge', value: '2' }, '>= ?', ['2']],
    [{ op: 'lt', value: '2' }, '< ?', ['2']],
    [{ op: 'le', value: '2' }, '<= ?', ['2']],
    [{ op: 'null' }, 'IS NULL', []],
    [{ op: 'notnull' }, 'IS NOT NULL', []]
  ]
  for (const [filter, sql, params] of filters) {
    assert.deepEqual(countSql({ ...query, filters: [{ column: 'n', filter }] }), {
      sql: 'SELECT COUNT(*) FROM `my-db`.`a``b` WHERE `n` ' + sql, params
    })
  }
})

test('contains, search, raw WHERE and sorting compose with literal LIKE escaping', () => {
  const searchSql = (name: string) => "LOWER(CAST(`" + name + "` AS CHAR)) LIKE LOWER(?) ESCAPE '!\'"
  const filtered: TableQuery = {
    ...query,
    filters: [{ column: 'label', filter: { op: 'contains', value: 'X%_!\\' } }],
    search: "O'Reilly",
    where: 'n > 0 OR n IS NULL',
    sort: [{ column: 'n', dir: 'desc' }, { column: 'label', dir: 'asc' }]
  }
  const where = ' WHERE ' + searchSql('label') + ' AND (' + searchSql('n') +
    ' OR ' + searchSql('label') + ') AND (n > 0 OR n IS NULL)'
  const params = ['%X!%!_!!\\%', "%O'Reilly%", "%O'Reilly%"]
  assert.deepEqual(pageSql({ ...filtered, offset: 10, limit: 2 }), {
    sql: 'SELECT * FROM `my-db`.`a``b`' + where + ' ORDER BY `n` DESC, `label` ASC LIMIT ? OFFSET ?',
    params: [...params, 2, 10]
  })
  assert.deepEqual(countSql(filtered), { sql: 'SELECT COUNT(*) FROM `my-db`.`a``b`' + where, params })
})

import { describeError, contextualError } from '../../../src/worker/drivers/mysql/errors.ts'
import { convertValue, castField, columnFromField } from '../../../src/worker/drivers/mysql/values.ts'
import type { TypeCastField, FieldPacket } from 'mysql2'

test('maps server error numbers and SQLSTATE without inventing positions', () => {
  assert.equal(describeError({ errno: 1045, sqlState: '28000', sqlMessage: 'Access denied' }).code, 'auth_failed')
  assert.equal(describeError({ errno: 1317, sqlState: '70100', sqlMessage: 'Query execution was interrupted' }).code, 'cancelled')
  const syntax = describeError({ code: 'ER_PARSE_ERROR', errno: 1064, sqlState: '42000', sqlMessage: 'Syntax error near FROM' })
  assert.equal(syntax.code, 'driver')
  assert.match(syntax.message, /1064/)
  assert.match(syntax.message, /42000/)
  assert.match(syntax.message, /Syntax error near FROM/)
  assert.equal(syntax.position, undefined)
})

test('maps network and TLS errors, preserving the target but not passwords', () => {
  for (const code of ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH']) {
    const mapped = describeError({ code, address: '127.0.0.1', port: 53306, message: 'connection failed' })
    assert.equal(mapped.code, 'network')
    assert.match(mapped.message, /127\.0\.0\.1:53306/)
  }
  assert.equal(describeError({ message: 'connect timeout' }).code, 'network')
  for (const code of ['HANDSHAKE_SSL_ERROR', 'HANDSHAKE_NO_SSL_SUPPORT', 'CERT_HAS_EXPIRED', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID']) {
    assert.equal(describeError({ code, message: 'certificate failure' }).code, 'tls')
  }
  const error = contextualError({ code: 'ECONNREFUSED', message: 'failed with secretxyz' },
    { host: '127.0.0.1', port: 53306, password: 'secretxyz' })
  const mapped = describeError(error)
  assert.equal(mapped.code, 'network')
  assert.match(mapped.message, /127\.0\.0\.1:53306/)
  assert.doesNotMatch(mapped.message, /secretxyz/)
  assert.doesNotMatch(error.message, /secretxyz/)
})

test('values preserve scalar, binary, JSON and date fidelity', () => {
  for (const scalar of [null, true, 0, '9007199254740993', '12345678901234.56789', '2026-12-04 10:20:30.123456', '한글', 'x'.repeat(5000)]) {
    assert.equal(convertValue(scalar), scalar)
  }
  const bytes = Buffer.alloc(300, 255)
  const raw = convertValue(bytes)
  assert.ok(raw instanceof Uint8Array)
  assert.deepEqual(raw, new Uint8Array(bytes))
  assert.equal(convertValue(9007199254740993n), '9007199254740993')
  assert.equal(convertValue([1, 2]), '[1,2]')
})

test('custom type cast retains raw JSON, reads BIT(1) numerically, leaves normal values alone', () => {
  const field = (type: TypeCastField['type'], length: number, content: Buffer | null): TypeCastField => ({
    type, length, db: '', table: '', name: 'x',
    string: encoding => content?.toString(encoding as BufferEncoding) ?? null,
    buffer: () => content,
    geometry: () => { throw new Error('unexpected geometry read') }
  })
  const unexpected = () => { throw new Error('unexpected default parser') }
  const json = '{"n": 9007199254740993, "s": "한글"}'
  assert.equal(castField(field('JSON', 100, Buffer.from(json)), unexpected), json)
  assert.equal(castField(field('JSON', 100, null), unexpected), null)
  assert.equal(castField(field('BIT', 1, Buffer.from([1])), unexpected), 1)
  assert.equal(castField(field('BIT', 1, Buffer.from([0])), unexpected), 0)
  assert.equal(castField(field('BIT', 1, null), unexpected), null)
  assert.equal(castField(field('TINY', 1, Buffer.from('1')), () => 1), 1)
})

test('result columns use MySQL type names and nullability from field flags', () => {
  const field = (type: number, flags: number, characterSet = 45) => ({
    name: 'v', columnType: type, flags, characterSet
  }) as FieldPacket
  assert.deepEqual(columnFromField(field(8, 1)), { name: 'v', type: 'BIGINT', nullable: false })
  assert.deepEqual(columnFromField(field(252, 0)), { name: 'v', type: 'TEXT', nullable: true })
  assert.deepEqual(columnFromField(field(252, 0, 63)), { name: 'v', type: 'BLOB', nullable: true })
})
