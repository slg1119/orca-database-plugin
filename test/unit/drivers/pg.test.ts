import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TableQuery } from '../../../src/worker/drivers/driver.ts'
import { countSql, pageSql, quoteIdent, setSchemaSql } from '../../../src/worker/drivers/pg/sql.ts'
import { connectionError, describeError } from '../../../src/worker/drivers/pg/errors.ts'
import { textParser } from '../../../src/worker/drivers/pg/values.ts'
import { clientConfig } from '../../../src/worker/drivers/pg/session.ts'
import type { PeerCertificate } from 'node:tls'
import type { ResolvedTarget } from '../../../src/worker/drivers/driver.ts'

const base: TableQuery = {
  schema: 'my"schema',
  table: 'order',
  columns: [{ name: 'id', type: 'int4' }, { name: 'full name', type: 'text' }],
  filters: [],
  sort: []
}

test('quotes reserved identifiers and embedded double quotes', () => {
  assert.equal(quoteIdent('a"b'), '"a""b"')
  assert.equal(setSchemaSql('my"schema'), 'SET search_path TO "my""schema"')
})

test('pages an unfiltered qualified table and counts without order or paging', () => {
  assert.deepEqual(pageSql({ ...base, offset: 20, limit: 10 }), {
    sql: 'SELECT * FROM "my""schema"."order" LIMIT $1 OFFSET $2',
    params: [10, 20]
  })
  assert.deepEqual(countSql(base), {
    sql: 'SELECT COUNT(*) FROM "my""schema"."order"',
    params: []
  })
})

test('all filter operators use inferred typed parameters, with null tests and escaped contains', () => {
  const q: TableQuery = {
    ...base,
    filters: [
      { column: 'id', filter: { op: 'eq', value: '1' } },
      { column: 'id', filter: { op: 'ne', value: '2' } },
      { column: 'id', filter: { op: 'gt', value: '0' } },
      { column: 'id', filter: { op: 'ge', value: '1' } },
      { column: 'id', filter: { op: 'lt', value: '9' } },
      { column: 'id', filter: { op: 'le', value: '8' } },
      { column: 'full name', filter: { op: 'null' } },
      { column: 'full name', filter: { op: 'notnull' } },
      { column: 'full name', filter: { op: 'contains', value: 'a%_\\b' } }
    ]
  }
  assert.deepEqual(countSql(q), {
    sql: 'SELECT COUNT(*) FROM "my""schema"."order" WHERE "id" = $1 AND "id" <> $2 AND "id" > $3 AND "id" >= $4 AND "id" < $5 AND "id" <= $6 AND "full name" IS NULL AND "full name" IS NOT NULL AND "full name"::text ILIKE $7',
    params: ['1', '2', '0', '1', '9', '8', '%a\\%\\_\\\\b%']
  })
})

test('search OR across columns, raw where grouped with filters, sort and paging', () => {
  const q: TableQuery = {
    ...base,
    filters: [{ column: 'id', filter: { op: 'ge', value: '3' } }],
    search: "O'Reilly",
    where: 'true OR false',
    sort: [{ column: 'full name', dir: 'desc' }, { column: 'id', dir: 'asc' }]
  }
  const predicate = ' FROM "my""schema"."order" WHERE "id" >= $1 AND ("id"::text ILIKE $2 OR "full name"::text ILIKE $2) AND (true OR false)'
  assert.deepEqual(pageSql({ ...q, limit: 4, offset: 2 }), {
    sql: 'SELECT *' + predicate + ' ORDER BY "full name" DESC, "id" ASC LIMIT $3 OFFSET $4',
    params: ['3', "%O'Reilly%", 4, 2]
  })
  assert.deepEqual(countSql(q), {
    sql: 'SELECT COUNT(*)' + predicate,
    params: ['3', "%O'Reilly%"]
  })
  assert.deepEqual(countSql({ ...base, search: 'x', columns: [] }), {
    sql: 'SELECT COUNT(*) FROM "my""schema"."order" WHERE FALSE',
    params: []
  })
})

test('maps PostgreSQL auth, cancelled and server syntax errors with positions', () => {
  assert.equal(describeError({ code: '28P01', message: 'password authentication failed' }).code, 'auth_failed')
  assert.equal(describeError({ code: '28000', message: 'invalid authorization' }).code, 'auth_failed')
  assert.equal(describeError({ code: '57014', message: 'canceling statement due to user request' }).code, 'cancelled')
  assert.equal(describeError({ code: '42601', message: 'syntax error near "timeout expired"' }).code, 'driver')
  assert.deepEqual(describeError({ code: '42601', message: 'syntax error', position: '8' }), {
    code: 'driver', message: 'syntax error (42601)', position: 7
  })
})

test('maps network errors with the dial endpoint', () => {
  for (const code of ['ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET']) {
    const error = describeError(connectionError({ code, message: 'connection failed' }, {
      host: '127.0.0.1', port: 55432, password: 'secret'
    }))
    assert.equal(error.code, 'network')
    assert.match(error.message, /127\.0\.0\.1:55432/)
    assert.ok(!error.message.includes('secret'))
  }
  assert.equal(describeError({ message: 'timeout expired' }).code, 'network')
  assert.equal(describeError({ message: 'Connection terminated due to connection timeout' }).code, 'network')
})

test('maps SSL negotiation and certificate errors', () => {
  for (const error of [
    { code: 'SELF_SIGNED_CERT_IN_CHAIN', message: 'self signed certificate in certificate chain' },
    { code: 'ERR_TLS_CERT_ALTNAME_INVALID', message: 'Hostname/IP does not match certificate' },
    { code: 'ERR_OSSL_PEM_NO_START_LINE', message: 'PEM routines: no start line' },
    { code: 'CERT_HAS_EXPIRED', message: 'certificate has expired' },
    { message: 'The server does not support SSL connections' }
  ]) assert.equal(describeError(error).code, 'tls')
})

test('redaction preserves network classification for uncoded connect timeouts', () => {
  const error = connectionError({ message: 'timeout expired' }, { host: 'localhost', port: 5432, password: 'timeout' })
  assert.equal(describeError(error).code, 'network')
  assert.match(describeError(error).message, /localhost:5432/)
  assert.ok(!describeError(error).message.includes('timeout'))
})

test('connection errors redact passwords even if a library includes them', () => {
  const error = connectionError({ code: '28P01', message: 'password p@ssword rejected' }, {
    host: 'localhost', port: 5432, password: 'p@ssword'
  })
  assert.equal(describeError(error).code, 'auth_failed')
  assert.ok(!describeError(error).message.includes('p@ssword'))
  assert.ok(!String(error).includes('p@ssword'))
})

test('text parsers preserve precision and server text, including exotic values', () => {
  const cases: [number, string][] = [
    [20, '9007199254740993'], [1700, '12345678901234.56789'],
    [1082, '2026-12-04'], [1114, '2026-12-04 09:00:00.123456'],
    [1184, '2026-12-04 09:00:00+09'], [1083, '09:00:00.123456'],
    [1266, '09:00:00+09'], [1186, '1 day 02:00:00'], [790, '$123.45'],
    [114, '{"x": 9007199254740993}'], [3802, '{"x": 9007199254740993}'],
    [2950, '74ef1380-6eb2-4e30-89cc-2a86195a2bdf'], [1007, '{1,NULL,3}'],
    [99999, '(a,b)'], [25, '한글🙂'.repeat(1500)]
  ]
  for (const [oid, value] of cases) assert.equal(textParser(oid)(value), value)
})

test('text parsers convert boolean, small integers, floats and bytea', () => {
  assert.equal(textParser(16)('t'), true)
  assert.equal(textParser(16)('f'), false)
  assert.equal(textParser(21)('-32768'), -32768)
  assert.equal(textParser(23)('2147483647'), 2147483647)
  assert.equal(textParser(700)('1.5'), 1.5)
  assert.equal(textParser(701)('3.141592653589793'), Math.PI)
  const bytes = textParser(17)('\\x' + 'ff'.repeat(300))
  assert.deepEqual(bytes, new Uint8Array(300).fill(255))
})

test('TLS options verify against the original database host through a tunnel', () => {
  const target: ResolvedTarget = {
    host: '127.0.0.1', port: 54321, originalHost: 'db.example.test',
    database: 'test', user: 'user', password: 'secret', tls: { mode: 'disable' },
    readOnly: false, connectTimeoutMs: 1000, purpose: 'console'
  }
  assert.equal(clientConfig(target).ssl, false)
  const required = clientConfig({ ...target, tls: { mode: 'require' } }).ssl
  assert.deepEqual(required, { rejectUnauthorized: false })
  const ca = clientConfig({ ...target, tls: { mode: 'verify-ca', ca: 'pem' } }).ssl
  assert.ok(ca && typeof ca === 'object')
  assert.equal(ca.ca, 'pem')
  assert.equal(ca.rejectUnauthorized, true)
  const certificate = { subject: { CN: target.originalHost }, subjectaltname: 'DNS:db.example.test' } as PeerCertificate
  assert.equal(ca.checkServerIdentity?.('irrelevant', certificate), undefined)
  const full = clientConfig({ ...target, tls: { mode: 'verify-full', ca: 'pem' } }).ssl
  assert.ok(full && typeof full === 'object')
  assert.equal(full.servername, target.originalHost)
  assert.equal(full.rejectUnauthorized, true)
  assert.equal(full.checkServerIdentity?.('127.0.0.1', certificate), undefined)
  assert.ok(full.checkServerIdentity?.('127.0.0.1', {
    subject: { CN: 'wrong.example.test' }, subjectaltname: 'DNS:wrong.example.test'
  } as PeerCertificate))
})
