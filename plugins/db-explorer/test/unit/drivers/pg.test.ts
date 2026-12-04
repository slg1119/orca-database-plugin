import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { TableQuery } from '../../../src/worker/drivers/driver.ts'
import { countSql, pageSql, quoteIdent, setSchemaSql } from '../../../src/worker/drivers/pg/sql.ts'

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
