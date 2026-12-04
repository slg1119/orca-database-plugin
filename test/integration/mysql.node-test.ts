import assert from 'node:assert/strict'
import { describe, test, before, after } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import mysql from '../../src/worker/drivers/mysql.ts'
import type { ExecOutcome, ResolvedTarget, Session, TableQuery } from '../../src/worker/drivers/driver.ts'
import type { ColumnFilter } from '../../src/shared/model.ts'
import { toTableQuery } from '../../src/worker/handlers/table.ts'

const database = process.env.MYSQL_DB ?? 'dbx'
const target: ResolvedTarget = {
  host: process.env.MYSQL_HOST ?? '127.0.0.1',
  originalHost: process.env.MYSQL_HOST ?? '127.0.0.1',
  port: Number(process.env.MYSQL_PORT ?? 53306),
  database,
  user: process.env.MYSQL_USER ?? 'dbx',
  password: process.env.MYSQL_PASSWORD ?? 'dbx',
  tls: { mode: 'require' },
  readOnly: false,
  connectTimeoutMs: 2000,
  purpose: 'console'
}
const parent = 'dbx_mysql_parent'
const table = 'dbx_mysql_values'
const view = 'dbx_mysql_view'
const longText = '가'.repeat(5000)
const bytes = Buffer.from(Array.from({ length: 300 }, (_, index) => index % 256))

function rows(result: ExecOutcome): Extract<ExecOutcome, { kind: 'rows' }> {
  assert.equal(result.kind, 'rows')
  return result
}

describe('MySQL 8.4 integration', { skip: process.env.DB_IT !== '1' }, () => {
  let session: Session
  const qualified = (name: string) => mysql.quoteIdent(database) + '.' + mysql.quoteIdent(name)
  const ref = { schema: database, table }
  const run = (sql: string, params?: unknown[], maxRows = 1000) => session.execute(sql, { maxRows, params })

  before(async () => {
    session = await mysql.open(target)
    // The compose database is the fixture schema. Drop only our objects, in FK order.
    await run('DROP VIEW IF EXISTS ' + qualified(view))
    await run('DROP TABLE IF EXISTS ' + qualified(table))
    await run('DROP TABLE IF EXISTS ' + qualified(parent))
    await run('CREATE TABLE ' + qualified(parent) + ' (id INT PRIMARY KEY)')
    await run('INSERT INTO ' + qualified(parent) + ' VALUES (1)')
    await run(`CREATE TABLE ${qualified(table)} (
      id INT PRIMARY KEY COMMENT 'primary identifier',
      parent_id INT,
      large_id BIGINT,
      amount DECIMAL(20,5),
      label VARCHAR(100) COLLATE utf8mb4_bin NOT NULL DEFAULT 'default label' COMMENT 'display label',
      body TEXT,
      tiny BOOLEAN,
      bit_value BIT(1),
      date_value DATE,
      ts TIMESTAMP(6),
      dt DATETIME(6),
      time_value TIME(6),
      payload JSON,
      digest VARBINARY(300),
      fixed_bytes BINARY(3),
      blob_value BLOB,
      UNIQUE KEY ux_label (label),
      CONSTRAINT fk_parent FOREIGN KEY (parent_id) REFERENCES ${qualified(parent)} (id)
    ) COMMENT='MySQL driver fixture'`)
    const insert = 'INSERT INTO ' + qualified(table) +
      ' (id,parent_id,large_id,amount,label,body,tiny,bit_value,date_value,ts,dt,time_value,payload,digest,fixed_bytes,blob_value)' +
      ' VALUES (?,?,?,?,?,?,?,b\'1\',?,?,?,?,?,?,?,?)'
    assert.deepEqual(await run(insert, [1, 1, '9007199254740993', '12345678901234.56789', 'Alpha%_한글',
      longText, 1, '2026-12-04', '2026-12-04 10:20:30.123456', '2026-12-04 10:20:30.654321',
      '-12:34:56.123456', '{"n":9007199254740993,"s":"한글"}', bytes, Buffer.from([0, 1, 255]), bytes]),
    { kind: 'update', affected: 1 })
    assert.deepEqual(await run('INSERT INTO ' + qualified(table) + " (id,label,amount) VALUES (2,'beta',2.50000),(3,'gamma',3.50000),(4,'alphaXY',4.50000)"),
      { kind: 'update', affected: 3 })
    await run('CREATE VIEW ' + qualified(view) + ' AS SELECT id,label FROM ' + qualified(table))
  })

  after(async () => {
    if (session && !session.closed) {
      try {
        await run('DROP VIEW IF EXISTS ' + qualified(view))
        await run('DROP TABLE IF EXISTS ' + qualified(table))
        await run('DROP TABLE IF EXISTS ' + qualified(parent))
      } finally {
        await session.close()
      }
    }
  })

  test('connects, reports version and supports current schema switching', async () => {
    assert.match(session.serverVersion, /\d+\.\d+/)
    assert.equal(session.closed, false)
    assert.deepEqual(rows(await run(mysql.currentSchemaSql)).rows, [[database]])
    assert.deepEqual(await run(mysql.setSchemaSql(database)), { kind: 'ok' })
  })

  test('introspects schemas, tables, views, comments, columns, indexes and foreign keys', async () => {
    const schemas = await mysql.introspect.schemas(session)
    assert.equal(schemas.current, database)
    assert.ok(schemas.schemas.some(s => s.name === database && !s.isSystem))
    assert.ok(schemas.schemas.some(s => s.name === 'information_schema' && s.isSystem))
    const objects = await mysql.introspect.objects(session, database)
    assert.ok(objects.tables.some(o => o.name === table && o.comment === 'MySQL driver fixture'))
    assert.ok(objects.tables.some(o => o.name === parent))
    assert.ok(objects.views.some(o => o.name === view))
    assert.deepEqual(objects.matviews, [])
    const detail = await mysql.introspect.columns(session, ref)
    assert.deepEqual(detail.columns.slice(0, 5).map(c => c.name), ['id', 'parent_id', 'large_id', 'amount', 'label'])
    assert.equal(detail.columns[0]?.ordinal, 1)
    assert.equal(detail.columns[0]?.isPrimaryKey, true)
    assert.equal(detail.columns[0]?.comment, 'primary identifier')
    assert.equal(detail.columns[1]?.nullable, true)
    assert.equal(detail.columns[4]?.default, 'default label')
    assert.equal(detail.columns[4]?.comment, 'display label')
    assert.equal(detail.columns[4]?.nullable, false)
    assert.ok(detail.indexes.some(i => i.primary && i.unique && i.columns.join() === 'id'))
    assert.ok(detail.indexes.some(i => i.name === 'ux_label' && i.unique && i.columns.join() === 'label'))
    assert.deepEqual(detail.foreignKeys.find(f => f.name === 'fk_parent'), {
      name: 'fk_parent', columns: ['parent_id'], refSchema: database, refTable: parent, refColumns: ['id']
    })
    assert.match(await mysql.introspect.ddl(session, database, table, 'table'), /CREATE TABLE.*dbx_mysql_values/i)
    assert.match(await mysql.introspect.ddl(session, database, view, 'view'), /VIEW.*dbx_mysql_view/i)
    const completion = await mysql.introspect.completion(session, [database], 100)
    assert.ok(completion[database]?.[table]?.includes('label'))
    const limited = await mysql.introspect.completion(session, [database, 'information_schema'], 1)
    assert.equal(Object.values(limited).reduce((n, objects) => n + Object.keys(objects).length, 0), 1)
    assert.deepEqual(await mysql.introspect.completion(session, [database], 0), {})
    const estimate = await mysql.introspect.estimatedCount(session, ref)
    assert.ok(estimate === null || typeof estimate === 'number')
  })

  test('preserves raw values, duplicate column labels, nulls, and zero-row result columns', async () => {
    const result = rows(await run('SELECT * FROM ' + qualified(table) + ' ORDER BY id'))
    const first = result.rows[0]!
    assert.deepEqual(first.slice(0, 12), [1, 1, '9007199254740993', '12345678901234.56789',
      'Alpha%_한글', longText, 1, 1, '2026-12-04', '2026-12-04 10:20:30.123456',
      '2026-12-04 10:20:30.654321', '-12:34:56.123456'])
    assert.equal(typeof first[12], 'string')
    assert.match(String(first[12]), /9007199254740993/)
    assert.match(String(first[12]), /한글/)
    assert.deepEqual(first[13], new Uint8Array(bytes))
    assert.deepEqual(first[14], new Uint8Array([0, 1, 255]))
    assert.deepEqual(first[15], new Uint8Array(bytes))
    assert.equal(result.rows[1]?.[2], null)
    assert.equal(result.rows[1]?.[13], null)
    assert.equal(result.columns[2]?.type, 'BIGINT')
    assert.equal(result.columns[0]?.nullable, false)
    assert.equal(result.columns[1]?.nullable, true)
    assert.equal(result.truncated, false)
    assert.deepEqual(rows(await run('SELECT 1 AS a, 2 AS a')).rows, [['1', '2']])
    const empty = rows(await run('SELECT id FROM ' + qualified(table) + ' WHERE 1=0'))
    assert.deepEqual(empty.rows, [])
    assert.equal(empty.columns[0]?.name, 'id')
    assert.equal(empty.truncated, false)
  })

  test('truncates without breaking the session and distinguishes DDL from DML', async () => {
    const limited = rows(await run('SELECT id FROM ' + qualified(table) + ' ORDER BY id', undefined, 2))
    assert.deepEqual(limited.rows, [[1], [2]])
    assert.equal(limited.truncated, true)
    const exact = rows(await run('SELECT id FROM ' + qualified(table) + ' WHERE id <= 2', undefined, 2))
    assert.equal(exact.truncated, false)
    const zero = rows(await run('SELECT id FROM ' + qualified(table), undefined, 0))
    assert.deepEqual(zero.rows, [])
    assert.equal(zero.truncated, true)
    assert.deepEqual(rows(await run('SELECT 42')).rows, [['42']])
    assert.deepEqual(await run('UPDATE ' + qualified(table) + " SET label='BETA' WHERE id=2"), { kind: 'update', affected: 1 })
    assert.deepEqual(await run('/* no match */ UPDATE ' + qualified(table) + " SET label='BETA' WHERE id=-1"), { kind: 'update', affected: 0 })
    assert.deepEqual(await run('CREATE TEMPORARY TABLE dbx_mysql_temp (id INT)'), { kind: 'ok' })
    assert.deepEqual(await run('DROP TEMPORARY TABLE dbx_mysql_temp'), { kind: 'ok' })
    assert.deepEqual(await run('CREATE TEMPORARY TABLE dbx_mysql_temp AS SELECT 1 AS id'), { kind: 'ok' })
    await run('DROP TEMPORARY TABLE dbx_mysql_temp')
    await assert.rejects(run('SELECT 1; SELECT 2'))
  })

  test('interrupts large results at the row limit and reuses the session', { timeout: 8000 }, async () => {
    const ctes = `WITH RECURSIVE a(n) AS (
      SELECT 1 UNION ALL SELECT n + 1 FROM a WHERE n < 2000
    ), b(n) AS (
      SELECT 1 UNION ALL SELECT n + 1 FROM b WHERE n < 2000
    )`
    assert.deepEqual(rows(await run(ctes + ' SELECT /*+ SET_VAR(cte_max_recursion_depth=2000) */ COUNT(*) FROM a CROSS JOIN b')).rows, [['4000000']])
    const start = Date.now()
    const result = rows(await run(ctes + ` SELECT /*+ SET_VAR(cte_max_recursion_depth=2000) */ a.n, REPEAT(CONCAT(a.n, ':', b.n, ':'), 64) AS payload FROM a CROSS JOIN b`, undefined, 10))
    assert.equal(result.rows.length, 10)
    assert.equal(result.truncated, true)
    assert.ok(Date.now() - start < 2000)
    assert.deepEqual(rows(await run('SELECT 1')).rows, [['1']])
  })

  test('pages and counts each filter, LIKE literals, all-column search, WHERE, sort and offset', async () => {
    const columns = (await mysql.introspect.columns(session, ref)).columns
    const base: TableQuery = { ...ref, columns, sort: [{ column: 'id', dir: 'asc' }], filters: [] }
    const check = async (query: TableQuery, expected: number[], offset = 0, limit = 100, count = expected.length) => {
      const page = mysql.pageSql({ ...query, offset, limit })
      assert.deepEqual(rows(await run(page.sql, page.params)).rows.map(r => r[0]), expected)
      const tally = mysql.countSql(query)
      assert.equal(Number(rows(await run(tally.sql, tally.params)).rows[0]?.[0]), count)
    }
    const cases: [string, ColumnFilter, number[]][] = [
      ['id', { op: 'eq', value: '2' }, [2]],
      ['large_id', { op: 'eq', value: '9007199254740993' }, [1]],
      ['large_id', { op: 'eq', value: '9007199254740992' }, []],
      ['amount', { op: 'eq', value: '12345678901234.56789' }, [1]],
      ['amount', { op: 'eq', value: '12345678901234.56788' }, []],
      ['id', { op: 'ne', value: '2' }, [1, 3, 4]],
      ['amount', { op: 'gt', value: '3.5' }, [1, 4]],
      ['id', { op: 'ge', value: '3' }, [3, 4]],
      ['id', { op: 'lt', value: '3' }, [1, 2]],
      ['id', { op: 'le', value: '2' }, [1, 2]],
      ['parent_id', { op: 'null' }, [2, 3, 4]],
      ['parent_id', { op: 'notnull' }, [1]],
      ['label', { op: 'eq', value: 'gamma' }, [3]],
      ['label', { op: 'contains', value: 'aLPHA%_' }, [1]]
    ]
    for (const [column, filter, expected] of cases) await check({ ...base, filters: [{ column, filter }] }, expected)
    await check({ ...base, search: '한글', where: 'id = 1 OR id = 2' }, [1])
    await check({ ...base, where: 'id > 1', sort: [{ column: 'id', dir: 'desc' }] }, [3], 1, 1, 3)
  })

  test('pages primary keys in stable order across an update without a user sort', async () => {
    const orderTable = 'dbx_mysql_page_order'
    await run(`CREATE TABLE ${qualified(orderTable)} (id INT PRIMARY KEY, note VARCHAR(40))`)
    try {
      await run(`INSERT INTO ${qualified(orderTable)} VALUES (30, 'thirty'), (10, 'ten'), (20, 'twenty')`)
      await run(`UPDATE ${qualified(orderTable)} SET note = 'updated' WHERE id = 10`)
      const detail = await mysql.introspect.columns(session, { schema: database, table: orderTable })
      const query = toTableQuery(database, orderTable, detail.columns, undefined, undefined, detail.indexes)
      assert.deepEqual(query.sort, [{ column: 'id', dir: 'asc' }])

      const ids: number[] = []
      for (let offset = 0; offset < 3; offset++) {
        const page = mysql.pageSql({ ...query, offset, limit: 1 })
        ids.push(Number(rows(await run(page.sql, page.params, 1)).rows[0]?.[0]))
      }
      assert.deepEqual(ids, [10, 20, 30])
      assert.equal(new Set(ids).size, ids.length)
    } finally {
      await run(`DROP TABLE ${qualified(orderTable)}`)
    }
  })

  test('cancels SLEEP in under two seconds and keeps the session usable', { timeout: 5000 }, async () => {
    const executing = run('SELECT SLEEP(30)')
    const rejected = assert.rejects(executing, error => mysql.describeError(error).code === 'cancelled')
    await delay(150)
    const start = Date.now()
    await session.cancel()
    await rejected
    assert.ok(Date.now() - start < 2000)
    assert.deepEqual(rows(await run('SELECT 1')).rows, [['1']])
    await session.cancel()
  })

  test('applies read-only and statement timeout on the server', async () => {
    const readonly = await mysql.open({ ...target, readOnly: true, purpose: 'meta', statementTimeoutMs: 250 })
    try {
      assert.equal(Number(rows(await readonly.execute('SELECT @@session.max_execution_time', { maxRows: 1 })).rows[0]?.[0]), 250)
      await assert.rejects(readonly.execute('INSERT INTO ' + qualified(parent) + ' VALUES (99)', { maxRows: 1 }))
      // MySQL returns SLEEP's value 1 rather than an interruption error.
      assert.deepEqual(rows(await readonly.execute('SELECT SLEEP(3)', { maxRows: 1 })).rows, [['1']])
      assert.deepEqual(rows(await readonly.execute('SELECT 1', { maxRows: 1 })).rows, [['1']])
    } finally {
      await readonly.close()
      assert.equal(readonly.closed, true)
    }
  })

  test('closes a busy session and settles its pending statement', { timeout: 2500 }, async () => {
    const busy = await mysql.open(target)
    try {
      const pending = assert.rejects(busy.execute('SELECT SLEEP(30)', { maxRows: 1 }))
      await delay(50)
      await busy.close()
      await pending
      assert.equal(busy.closed, true)
      await assert.rejects(busy.execute('SELECT 1', { maxRows: 1 }))
    } finally {
      await busy.close()
    }
  })

  test('maps authentication, network and parse errors, and enforces TLS', async () => {
    await assert.rejects(mysql.open({ ...target, password: 'wrong-password-db-explorer' }),
      error => mysql.describeError(error).code === 'auth_failed')
    await assert.rejects(mysql.open({ ...target, port: 1 }),
      error => {
        const info = mysql.describeError(error)
        return info.code === 'network' && info.message.includes(target.host + ':1')
      })
    await assert.rejects(run('SELEC 1'), error => {
      const info = mysql.describeError(error)
      return info.code === 'driver' && info.position === undefined && info.message.includes('1064')
    })
    await assert.rejects(mysql.open({ ...target, tls: { mode: 'verify-full' } }),
      error => mysql.describeError(error).code === 'tls')
    const required = await mysql.open({ ...target, tls: { mode: 'require' } })
    try {
      const cipher = rows(await required.execute("SHOW SESSION STATUS LIKE 'Ssl_cipher'", { maxRows: 1 }))
      assert.ok(cipher.rows[0]?.[1])
    } finally {
      await required.close()
    }
  })
})
