import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import pg from '../../src/worker/drivers/pg.ts'
import type { ExecOutcome, ResolvedTarget, Session, TableQuery } from '../../src/worker/drivers/driver.ts'
import type { ColumnFilter } from '../../src/shared/model.ts'
import { toTableQuery } from '../../src/worker/handlers/table.ts'

const host = process.env.PG_HOST ?? '127.0.0.1'
const target: ResolvedTarget = {
  host,
  originalHost: host,
  port: Number(process.env.PG_PORT ?? '55432'),
  database: process.env.PG_DB ?? 'dbx',
  user: process.env.PG_USER ?? 'dbx',
  password: process.env.PG_PASSWORD ?? 'dbx',
  tls: { mode: 'disable' },
  readOnly: false,
  connectTimeoutMs: 3000,
  purpose: 'console'
}

function rows(result: ExecOutcome): Extract<ExecOutcome, { kind: 'rows' }> {
  assert.equal(result.kind, 'rows')
  return result
}

const hasCode = (code: string) => (error: unknown) => pg.describeError(error).code === code
const schema = 'dbx_pg_it'
const table = 'sample'
const ref = { schema, table }
const bigText = '한글🙂x'.repeat(1250)
const blob = Buffer.from(Array.from({ length: 300 }, (_, index) => index % 256))
let session: Session
const execute = (sql: string, params: unknown[] = [], maxRows = 1000) => session.execute(sql, { params, maxRows })

describe('PostgreSQL real database', { skip: process.env.DB_IT !== '1' }, () => {
  before(async () => {
    session = await pg.open(target)
    await execute('DROP SCHEMA IF EXISTS dbx_pg_it CASCADE')
    await execute('CREATE SCHEMA dbx_pg_it')
    await execute('CREATE TABLE dbx_pg_it.parent (id integer PRIMARY KEY)')
    await execute('INSERT INTO dbx_pg_it.parent VALUES (1)')
    await execute(`CREATE TABLE dbx_pg_it.sample (
      id integer PRIMARY KEY,
      parent_id integer REFERENCES dbx_pg_it.parent(id),
      huge bigint UNIQUE, exact numeric(20,5), label varchar(80), body text, yes boolean,
      day date, stamp timestamp, zoned timestamptz, payload jsonb, bytes bytea,
      score integer DEFAULT 0 CHECK (score >= 0)
    )`)
    await execute('CREATE UNIQUE INDEX sample_label_uq ON dbx_pg_it.sample(label)')
    await execute("COMMENT ON TABLE dbx_pg_it.sample IS 'table comment'")
    await execute("COMMENT ON COLUMN dbx_pg_it.sample.label IS 'label comment'")
    await execute('CREATE VIEW dbx_pg_it.sample_view AS SELECT id, label FROM dbx_pg_it.sample')
    await execute("SET TIME ZONE 'UTC'")
    await execute("SET DateStyle TO 'ISO, YMD'")
    await execute(`INSERT INTO dbx_pg_it.sample
      (id,parent_id,huge,exact,label,body,yes,day,stamp,zoned,payload,bytes,score)
      VALUES (1,1,$1,$2,$3,$4,true,'2026-12-04','2026-12-04 01:02:03.123456',
         '2026-12-04 10:02:03.123456+09',$5,$6,5),
        (2,NULL,NULL,NULL,'Beta',NULL,false,NULL,NULL,NULL,NULL,NULL,10),
        (3,1,7,2.50000,'alpha two',NULL,true,NULL,NULL,NULL,NULL,NULL,20)`,
      ['9007199254740993', '12345678901234.56789', 'Alpha 한글', bigText, '{"n":9007199254740993}', blob])
    await execute('CREATE MATERIALIZED VIEW dbx_pg_it.sample_mv AS SELECT id FROM dbx_pg_it.sample')
    await execute('ANALYZE dbx_pg_it.sample')
  })

  after(async () => {
    if (session && !session.closed) {
      try { await execute('DROP SCHEMA IF EXISTS dbx_pg_it CASCADE') }
      finally { await session.close() }
    }
  })

  test('connect and preserve exact raw values and type names', async () => {
    assert.match(session.serverVersion, /^\d+/)
    const result = rows(await execute('SELECT * FROM dbx_pg_it.sample WHERE id = 1'))
    assert.deepEqual(result.columns.map(column => column.type), [
      'int4', 'int4', 'int8', 'numeric', 'varchar', 'text', 'bool',
      'date', 'timestamp', 'timestamptz', 'jsonb', 'bytea', 'int4'
    ])
    assert.deepEqual(result.rows[0], [
      1, 1, '9007199254740993', '12345678901234.56789', 'Alpha 한글', bigText, true,
      '2026-12-04', '2026-12-04 01:02:03.123456', '2026-12-04 01:02:03.123456+00',
      '{"n": 9007199254740993}', new Uint8Array(blob), 5
    ])
    assert.deepEqual(rows(await execute('SELECT parent_id, huge, body, yes, bytes FROM dbx_pg_it.sample WHERE id=2')).rows,
      [[null, null, null, false, null]])
    assert.deepEqual(rows(await execute("SELECT 1 AS duplicate, 2 AS duplicate, ARRAY[1,NULL,3], '12:34:56+09'::timetz")).rows,
      [[1, 2, '{1,NULL,3}', '12:34:56+09']])
  })

  test('bounded portal truncates, releases cursor and preserves exact-limit and empty results', async () => {
    const result = rows(await execute('SELECT generate_series(1,1000000) AS n', [], 3))
    assert.deepEqual(result.rows, [[1], [2], [3]])
    assert.equal(result.truncated, true)
    const exact = rows(await execute('SELECT generate_series(1,3)', [], 3))
    assert.equal(exact.truncated, false)
    assert.equal(exact.rows.length, 3)
    const empty = rows(await execute('SELECT id FROM dbx_pg_it.sample WHERE false'))
    assert.deepEqual(empty.columns.map(column => column.name), ['id'])
    assert.deepEqual(empty.rows, [])
    assert.equal(empty.truncated, false)
    assert.deepEqual(rows(await execute('SELECT 1', [], 0)).rows, [])
    assert.equal(rows(await execute('SELECT 1', [], 0)).truncated, true)
  })

  test('really stops portal execution after maxRows + 1, including zero-column SELECTs', async () => {
    await execute('CREATE TEMP SEQUENCE dbx_pg_sequence')
    const capped = rows(await execute("SELECT nextval('pg_temp.dbx_pg_sequence') FROM generate_series(1,1000)", [], 3))
    assert.deepEqual(capped.rows, [['1'], ['2'], ['3']])
    assert.equal(capped.truncated, true)
    assert.deepEqual(rows(await execute("SELECT nextval('pg_temp.dbx_pg_sequence')")).rows, [['5']])
    const zeroColumns = rows(await execute('SELECT FROM generate_series(1,5)', [], 2))
    assert.deepEqual(zeroColumns.columns, [])
    assert.deepEqual(zeroColumns.rows, [[], []])
    assert.equal(zeroColumns.truncated, true)
  })

  test('handles update counts, DDL and rejects multiple statements in extended mode', async () => {
    assert.deepEqual(await execute('UPDATE dbx_pg_it.sample SET yes=true WHERE id=1'), { kind: 'update', affected: 1 })
    assert.deepEqual(await execute('CREATE TEMP TABLE dbx_pg_temp (id int)'), { kind: 'ok' })
    const inserted = rows(await execute('INSERT INTO dbx_pg_temp SELECT generate_series(1,10) RETURNING id', [], 2))
    assert.equal(inserted.rows.length, 2)
    assert.equal(inserted.truncated, true)
    assert.deepEqual(rows(await execute('SELECT count(*) FROM dbx_pg_temp')).rows, [['10']])
    await assert.rejects(execute('SELECT 1; SELECT 2'), hasCode('driver'))
    assert.deepEqual(rows(await execute('SELECT 1')).rows, [[1]])
  })

  test('catalog schemas, objects and ordered columns with PK, indexes, FK and comments', async () => {
    const schemas = await pg.introspect.schemas(session)
    assert.ok(schemas.schemas.some(item => item.name === schema && !item.isSystem))
    assert.ok(schemas.schemas.some(item => item.name === 'pg_catalog' && item.isSystem))
    assert.ok(schemas.schemas.some(item => item.name === 'information_schema' && item.isSystem))
    await execute(pg.setSchemaSql(schema))
    assert.deepEqual(rows(await execute(pg.currentSchemaSql)).rows, [[schema]])
    assert.equal((await pg.introspect.schemas(session)).current, schema)

    const objects = await pg.introspect.objects(session, schema)
    assert.deepEqual(objects.tables.find(object => object.name === table), { name: table, comment: 'table comment' })
    assert.ok(objects.views.some(object => object.name === 'sample_view'))
    assert.ok(objects.matviews.some(object => object.name === 'sample_mv'))

    const detail = await pg.introspect.columns(session, ref)
    assert.deepEqual(detail.columns.map(column => column.ordinal), Array.from({ length: 13 }, (_, index) => index + 1))
    assert.deepEqual(detail.columns[0], {
      name: 'id', type: 'integer', ordinal: 1, nullable: false, isPrimaryKey: true, default: null, comment: null
    })
    assert.equal(detail.columns.find(column => column.name === 'label')?.comment, 'label comment')
    assert.equal(detail.columns.find(column => column.name === 'score')?.default, '0')
    assert.ok(detail.indexes.some(index => index.name === 'sample_pkey' && index.primary && index.unique && index.columns.join() === 'id'))
    assert.deepEqual(detail.indexes.find(index => index.name === 'sample_label_uq'), {
      name: 'sample_label_uq', columns: ['label'], unique: true, primary: false
    })
    assert.deepEqual(detail.foreignKeys, [{
      name: 'sample_parent_id_fkey', columns: ['parent_id'], refSchema: schema, refTable: 'parent', refColumns: ['id']
    }])
  })

  test('DDL reconstructs constraints, indexes, comments, and both view kinds; completion globally limited', async () => {
    const ddl = await pg.introspect.ddl(session, schema, table, 'table')
    for (const part of [
      'CREATE TABLE', '"dbx_pg_it"."sample"', 'PRIMARY KEY', 'UNIQUE (huge)', 'FOREIGN KEY',
      'CHECK', 'CREATE UNIQUE INDEX', 'COMMENT ON TABLE', 'COMMENT ON COLUMN', 'numeric(20,5)'
    ]) assert.ok(ddl.includes(part), part)
    assert.match(await pg.introspect.ddl(session, schema, 'sample_view', 'view'), /CREATE VIEW.*sample_view.* AS /s)
    assert.match(await pg.introspect.ddl(session, schema, 'sample_mv', 'matview'), /CREATE MATERIALIZED VIEW.*sample_mv.* AS /s)

    const completion = await pg.introspect.completion(session, [schema], 100)
    assert.deepEqual(completion[schema]?.sample, [
      'id', 'parent_id', 'huge', 'exact', 'label', 'body', 'yes', 'day', 'stamp', 'zoned', 'payload', 'bytes', 'score'
    ])
    const limited = await pg.introspect.completion(session, ['pg_catalog', schema], 5)
    assert.equal(Object.values(limited).reduce((count, tables) => count + Object.keys(tables).length, 0), 5)
    assert.ok(limited.pg_catalog && limited[schema])
    const estimate = await pg.introspect.estimatedCount(session, ref)
    assert.ok(estimate === null || typeof estimate === 'number')
    assert.equal(estimate, 3)
  })

  test('introspection handles quoted identifiers and primary INCLUDE columns', async () => {
    const weird = 'a"b'
    const qualified = pg.quoteIdent(schema) + '.' + pg.quoteIdent(weird)
    await execute('CREATE TABLE ' + qualified + ' ("key" int, "note" text, PRIMARY KEY ("key") INCLUDE ("note"))')
    try {
      const detail = await pg.introspect.columns(session, { schema, table: weird })
      assert.deepEqual(detail.columns.map(column => [column.name, column.isPrimaryKey]), [['key', true], ['note', false]])
      assert.ok((await pg.introspect.objects(session, schema)).tables.some(object => object.name === weird))
      assert.ok((await pg.introspect.ddl(session, schema, weird, 'table')).includes(qualified))
    } finally {
      await execute('DROP TABLE ' + qualified)
    }
  })

  test('page and count across every filter op, search, where, sort, offset and limit', async () => {
    const { columns } = await pg.introspect.columns(session, ref)
    const base: TableQuery = { ...ref, columns, filters: [], sort: [{ column: 'id', dir: 'asc' }] }
    const cases: [string, ColumnFilter, number[]][] = [
      ['score', { op: 'eq', value: '10' }, [2]],
      ['score', { op: 'ne', value: '10' }, [1, 3]],
      ['score', { op: 'gt', value: '10' }, [3]],
      ['score', { op: 'ge', value: '10' }, [2, 3]],
      ['score', { op: 'lt', value: '10' }, [1]],
      ['score', { op: 'le', value: '10' }, [1, 2]],
      ['label', { op: 'eq', value: 'Beta' }, [2]],
      ['label', { op: 'gt', value: 'Beta' }, [3]],
      ['label', { op: 'contains', value: 'aLpHa' }, [1, 3]],
      ['label', { op: 'contains', value: '%' }, []],
      ['huge', { op: 'null' }, [2]],
      ['huge', { op: 'notnull' }, [1, 3]]
    ]
    for (const [column, filter, ids] of cases) {
      const query = { ...base, filters: [{ column, filter }] }
      const page = pg.pageSql({ ...query, offset: 0, limit: 10 })
      assert.deepEqual(rows(await execute(page.sql, page.params)).rows.map(row => row[0]), ids, JSON.stringify(filter))
      const count = pg.countSql(query)
      assert.deepEqual(rows(await execute(count.sql, count.params)).rows, [[String(ids.length)]])
    }
    const query = {
      ...base,
      search: 'ALPHA',
      where: 'score >= 5 OR score = 0',
      sort: [{ column: 'score', dir: 'desc' as const }]
    }
    const page = pg.pageSql({ ...query, limit: 1, offset: 1 })
    assert.deepEqual(rows(await execute(page.sql, page.params)).rows.map(row => row[0]), [1])
    const count = pg.countSql(query)
    assert.deepEqual(rows(await execute(count.sql, count.params)).rows, [['2']])
  })

  test('pages primary keys in stable order across an update without a user sort', async () => {
    const orderTable = 'page_order'
    await execute(`CREATE TABLE ${pg.quoteIdent(schema)}.${pg.quoteIdent(orderTable)} (id integer PRIMARY KEY, note text)`)
    try {
      await execute(`INSERT INTO ${pg.quoteIdent(schema)}.${pg.quoteIdent(orderTable)} VALUES (30, 'thirty'), (10, 'ten'), (20, 'twenty')`)
      await execute(`UPDATE ${pg.quoteIdent(schema)}.${pg.quoteIdent(orderTable)} SET note = 'updated' WHERE id = 10`)
      const detail = await pg.introspect.columns(session, { schema, table: orderTable })
      const query = toTableQuery(schema, orderTable, detail.columns, undefined, undefined, detail.indexes)
      assert.deepEqual(query.sort, [{ column: 'id', dir: 'asc' }])

      const ids: number[] = []
      for (let offset = 0; offset < 3; offset++) {
        const page = pg.pageSql({ ...query, offset, limit: 1 })
        ids.push(Number(rows(await execute(page.sql, page.params, 1)).rows[0]?.[0]))
      }
      assert.deepEqual(ids, [10, 20, 30])
      assert.equal(new Set(ids).size, ids.length)
    } finally {
      await execute(`DROP TABLE ${pg.quoteIdent(schema)}.${pg.quoteIdent(orderTable)}`)
    }
  })

  test('cancels a running query in two seconds and keeps the session usable', { timeout: 5000 }, async () => {
    const started = performance.now()
    const running = assert.rejects(execute('SELECT pg_sleep(30)'), hasCode('cancelled'))
    await delay(100)
    await session.cancel()
    await running
    assert.ok(performance.now() - started < 2000)
    assert.deepEqual(rows(await execute('SELECT 42')).rows, [[42]])
  })

  test('server read-only settings reject writes', async () => {
    const readOnly = await pg.open({ ...target, readOnly: true })
    try {
      assert.deepEqual(rows(await readOnly.execute('SHOW default_transaction_read_only', { maxRows: 1 })).rows, [['on']])
      await assert.rejects(readOnly.execute('INSERT INTO dbx_pg_it.parent VALUES (5)', { maxRows: 1 }),
        (error: unknown) => /read-only transaction/i.test(pg.describeError(error).message))
    } finally {
      await readOnly.close()
    }
  })

  test('RESET ALL keeps the PostgreSQL read-only startup default', async () => {
    const readOnly = await pg.open({ ...target, readOnly: true })
    try {
      await readOnly.execute('RESET ALL', { maxRows: 1 })
      await assert.rejects(readOnly.execute('INSERT INTO dbx_pg_it.parent VALUES (5)', { maxRows: 1 }),
        (error: unknown) => /read-only transaction/i.test(pg.describeError(error).message))
    } finally {
      await readOnly.close()
    }
  })

  test('meta session statement timeout applies and remains usable', async () => {
    const meta = await pg.open({ ...target, purpose: 'meta', statementTimeoutMs: 100 })
    try {
      await assert.rejects(meta.execute('SELECT pg_sleep(2)', { maxRows: 1 }), hasCode('cancelled'))
      assert.deepEqual(rows(await meta.execute('SELECT 1', { maxRows: 1 })).rows, [[1]])
    } finally {
      await meta.close()
    }
  })

  test('maps auth, closed port, syntax position and TLS negotiation refusal', async () => {
    await assert.rejects(pg.open({ ...target, password: 'incorrect-password' }), hasCode('auth_failed'))
    await assert.rejects(pg.open({ ...target, port: 1 }), (error: unknown) => {
      const info = pg.describeError(error)
      assert.equal(info.code, 'network')
      assert.ok(info.message.includes(host + ':1'))
      return true
    })
    await assert.rejects(execute('SELECT FROM WHERE'), (error: unknown) => {
      const info = pg.describeError(error)
      assert.equal(info.code, 'driver')
      assert.match(info.message, /42601/)
      assert.equal(info.position, 12)
      return true
    })
    await assert.rejects(pg.open({ ...target, tls: { mode: 'require' } }), hasCode('tls'))
    assert.deepEqual(rows(await execute('SELECT 1')).rows, [[1]])
  })
})
