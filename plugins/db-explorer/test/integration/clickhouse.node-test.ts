import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import clickhouse from '../../src/worker/drivers/clickhouse.ts'
import type { ExecOutcome, ResolvedTarget, Session, TableQuery } from '../../src/worker/drivers/driver.ts'

const host = process.env.CLICKHOUSE_HOST ?? '127.0.0.1'
const target: ResolvedTarget = {
  host, originalHost: host, port: Number(process.env.CLICKHOUSE_PORT ?? '58123'), database: 'dbx',
  user: process.env.CLICKHOUSE_USER ?? 'dbx', password: process.env.CLICKHOUSE_PASSWORD ?? 'dbx',
  tls: { mode: 'disable' }, readOnly: false, connectTimeoutMs: 5000, purpose: 'console'
}

function rows(result: ExecOutcome): Extract<ExecOutcome, { kind: 'rows' }> {
  assert.equal(result.kind, 'rows')
  return result
}

const table = 'dbx_clickhouse_it'
const ref = { schema: 'dbx', table }
let session: Session
const execute = (sql: string, params: unknown[] = [], maxRows = 1000) => session.execute(sql, { params, maxRows })

describe('ClickHouse real database', { skip: process.env.DB_IT !== '1' }, () => {
  before(async () => {
    session = await clickhouse.open(target)
    await execute('DROP TABLE IF EXISTS `dbx`.`dbx_clickhouse_it`')
    await execute('CREATE TABLE ' + clickhouse.quoteIdent('dbx') + '.' + clickhouse.quoteIdent(table) + ` (
      id UInt64,
      amount Decimal(20,5),
      label String,
      moment DateTime64(6, 'UTC'),
      tags Array(String),
      attrs Map(String, String)
    ) ENGINE = MergeTree ORDER BY id`)
    await execute('INSERT INTO ' + clickhouse.quoteIdent('dbx') + '.' + clickhouse.quoteIdent(table) + ` VALUES
      (9007199254740993, 12345678901234.56789, 'Alpha 한글', '2026-12-04 01:02:03.123456', ['x','y'], {'k':'v'}),
      (2, 2.50000, 'Beta', '2026-12-04 02:00:00.000001', ['z'], {'q':'r'}),
      (3, 3.00000, 'alpha two', '2026-12-04 03:00:00.000001', [], {})`)
  })

  after(async () => {
    if (session && !session.closed) {
      try { await execute('DROP TABLE IF EXISTS `dbx`.`dbx_clickhouse_it`') }
      finally { await session.close() }
    }
  })

  test('connects and maps large integers, decimals, DateTime64, arrays, and maps faithfully', async () => {
    assert.match(session.serverVersion, /^\d+\.\d+/)
    const result = rows(await execute('SELECT id,amount,moment,tags,attrs FROM `dbx`.`dbx_clickhouse_it` ORDER BY id DESC LIMIT 1'))
    assert.equal(result.rows[0]?.[0], '9007199254740993')
    assert.equal(result.rows[0]?.[1], '12345678901234.56789')
    assert.equal(result.rows[0]?.[2], '2026-12-04 01:02:03.123456')
    assert.equal(result.rows[0]?.[3], '["x","y"]')
    assert.equal(result.rows[0]?.[4], '{"k":"v"}')
  })

  test('catalog databases, tables, columns, sorting key, DDL, completion, and count estimate', async () => {
    assert.ok((await clickhouse.introspect.schemas(session)).schemas.some(item => item.name === 'dbx'))
    assert.ok((await clickhouse.introspect.objects(session, 'dbx')).tables.some(item => item.name === table))
    const detail = await clickhouse.introspect.columns(session, ref)
    assert.deepEqual(detail.columns.map(column => column.name), ['id', 'amount', 'label', 'moment', 'tags', 'attrs'])
    assert.ok(detail.columns.find(column => column.name === 'amount')?.type.startsWith('Decimal'))
    assert.ok(detail.indexes.some(index => index.name === 'Sorting key' && index.columns.includes('id')))
    assert.deepEqual(detail.foreignKeys, [])
    const ddl = await clickhouse.introspect.ddl(session, 'dbx', table, 'table')
    assert.match(ddl, /ENGINE\s*=\s*MergeTree/i)
    assert.match(ddl, /ORDER BY\s+id/i)
    assert.ok((await clickhouse.introspect.completion(session, ['dbx'], 10)).dbx?.[table]?.includes('attrs'))
    const estimate = await clickhouse.introspect.estimatedCount(session, ref)
    assert.ok(estimate === null || estimate >= 3)
  })

  test('table paging, count, typed filters, search, and sorting execute on the server', async () => {
    const detail = await clickhouse.introspect.columns(session, ref)
    const query: TableQuery = {
      ...ref, columns: detail.columns,
      filters: [{ column: 'id', filter: { op: 'ge', value: '2' } }],
      search: 'alpha', where: 'id < 10', sort: [{ column: 'id', dir: 'asc' }]
    }
    const page = clickhouse.pageSql({ ...query, offset: 0, limit: 1 })
    assert.deepEqual(rows(await execute(page.sql, page.params)).rows, [[3, '3.00000', 'alpha two', '2026-12-04 03:00:00.000001', '[]', '{}']])
    const count = clickhouse.countSql(query)
    assert.equal(Number(rows(await execute(count.sql, count.params)).rows[0]?.[0]), 1)
  })

  test('read-only setting permits reads and rejects writes; cancel aborts and kills a running query', async () => {
    const readOnly = await clickhouse.open({ ...target, readOnly: true })
    try {
      assert.equal(rows(await readOnly.execute('SELECT 1', { maxRows: 1 })).rows[0]?.[0], 1)
      assert.deepEqual(await readOnly.execute(clickhouse.setSchemaSql('dbx'), { maxRows: 1 }), { kind: 'ok' })
      assert.equal(rows(await readOnly.execute(clickhouse.currentSchemaSql, { maxRows: 1 })).rows[0]?.[0], 'dbx')
      await assert.rejects(readOnly.execute('CREATE TABLE `dbx`.`must_not_write` (id UInt8) ENGINE=Memory', { maxRows: 1 }))
    } finally { await readOnly.close() }

    const running = session.execute('SELECT sleep(2)', { maxRows: 1 })
    const cancelled = assert.rejects(running, error => clickhouse.describeError(error).code === 'cancelled')
    await new Promise(resolve => setTimeout(resolve, 100))
    await session.cancel()
    await cancelled
    assert.equal(rows(await execute('SELECT 1', [], 1)).rows[0]?.[0], 1)
  })
})
