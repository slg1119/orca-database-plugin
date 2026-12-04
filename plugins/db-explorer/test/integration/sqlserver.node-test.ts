import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import sqlserver from '../../src/worker/drivers/sqlserver.ts'
import type { ExecOutcome, ResolvedTarget, Session, TableQuery } from '../../src/worker/drivers/driver.ts'

const host = process.env.SQLSERVER_HOST ?? '127.0.0.1'
const password = process.env.SQLSERVER_PASSWORD ?? 'dbxStrong!Pass123'
const target: ResolvedTarget = {
  host, originalHost: host, port: Number(process.env.SQLSERVER_PORT ?? '51433'), database: 'master',
  user: process.env.SQLSERVER_USER ?? 'sa', password,
  tls: { mode: 'disable' }, readOnly: false, connectTimeoutMs: 5000, purpose: 'console'
}

function rows(result: ExecOutcome): Extract<ExecOutcome, { kind: 'rows' }> {
  assert.equal(result.kind, 'rows')
  return result
}

const schema = 'dbx_sql_it'
const ref = { schema, table: 'sample' }
let session: Session
const execute = (sql: string, params: unknown[] = [], maxRows = 1000) => session.execute(sql, { params, maxRows })

describe('SQL Server real database', { skip: process.env.DB_IT !== '1' }, () => {
  before(async () => {
    session = await sqlserver.open(target)
    await execute("IF OBJECT_ID(N'dbo.dbx_sql_it_cleanup', N'P') IS NOT NULL DROP PROCEDURE dbo.dbx_sql_it_cleanup")
    await execute("IF OBJECT_ID(N'dbx_sql_it.sample_view',N'V') IS NOT NULL DROP VIEW [dbx_sql_it].[sample_view]")
    await execute("IF OBJECT_ID(N'dbx_sql_it.sample',N'U') IS NOT NULL DROP TABLE [dbx_sql_it].[sample]")
    await execute("IF OBJECT_ID(N'dbx_sql_it.parent',N'U') IS NOT NULL DROP TABLE [dbx_sql_it].[parent]")
    await execute("IF SCHEMA_ID(N'dbx_sql_it') IS NOT NULL EXEC(N'DROP SCHEMA dbx_sql_it')")
    await execute('CREATE SCHEMA ' + sqlserver.quoteIdent(schema))
    await execute('CREATE TABLE [dbx_sql_it].[parent] ([id] int NOT NULL PRIMARY KEY)')
    await execute('INSERT INTO [dbx_sql_it].[parent] VALUES (1)')
    await execute(`CREATE TABLE [dbx_sql_it].[sample] (
      [id] int NOT NULL PRIMARY KEY,
      [parent_id] int NULL REFERENCES [dbx_sql_it].[parent]([id]),
      [huge] bigint NULL UNIQUE,
      [amount] decimal(20,5) NULL,
      [label] nvarchar(80) NOT NULL,
      [payload] nvarchar(max) NULL,
      [bytes] varbinary(max) NULL,
      [yes] bit NOT NULL,
      [day] date NULL,
      [clock] time(7) NULL,
      [stamp] datetime2(7) NULL,
      [zoned] datetimeoffset(7) NULL,
      [score] int NOT NULL DEFAULT 0
    )`)
    await execute('CREATE INDEX [sample_label_idx] ON [dbx_sql_it].[sample]([label])')
    await execute("EXEC sys.sp_addextendedproperty @name=N'MS_Description',@value=N'table comment',@level0type=N'SCHEMA',@level0name=N'dbx_sql_it',@level1type=N'TABLE',@level1name=N'sample'")
    await execute("EXEC sys.sp_addextendedproperty @name=N'MS_Description',@value=N'label comment',@level0type=N'SCHEMA',@level0name=N'dbx_sql_it',@level1type=N'TABLE',@level1name=N'sample',@level2type=N'COLUMN',@level2name=N'label'")
    await execute('CREATE VIEW [dbx_sql_it].[sample_view] AS SELECT [id],[label] FROM [dbx_sql_it].[sample]')
    await execute(`INSERT INTO [dbx_sql_it].[sample]
      ([id],[parent_id],[huge],[amount],[label],[payload],[bytes],[yes],[day],[clock],[stamp],[zoned],[score]) VALUES
      (1,1,9007199254740993,12345678901234.56789,N'Alpha 한글',N'{"n":9007199254740993}',0x00FF,1,'2026-12-04','01:02:03.1234567','2026-12-04 01:02:03.1234567','2026-12-04 10:02:03.1234567 +09:00',5),
      (2,NULL,NULL,NULL,N'Beta',NULL,NULL,0,NULL,NULL,NULL,NULL,10),
      (3,1,7,2.50000,N'alpha two',NULL,NULL,1,NULL,NULL,NULL,NULL,20)`)
  })

  after(async () => {
    if (session && !session.closed) {
      try {
        await execute('DROP VIEW [dbx_sql_it].[sample_view]')
        await execute('DROP TABLE [dbx_sql_it].[sample]')
        await execute('DROP TABLE [dbx_sql_it].[parent]')
        await execute('DROP SCHEMA [dbx_sql_it]')
      } finally { await session.close() }
    }
  })

  test('connects and maps exact numeric, JSON text, binary, and temporal values', async () => {
    assert.match(session.serverVersion, /^\d+\.\d+/)
    const result = rows(await execute('SELECT [huge],[amount],[payload],[bytes],[day],[clock],[stamp],[zoned] FROM [dbx_sql_it].[sample] WHERE [id]=1'))
    assert.equal(result.rows[0]?.[0], '9007199254740993')
    assert.equal(result.rows[0]?.[1], '12345678901234.56789')
    assert.equal(result.rows[0]?.[2], '{"n":9007199254740993}')
    assert.deepEqual(result.rows[0]?.[3], new Uint8Array([0, 255]))
    assert.equal(result.rows[0]?.[4], '2026-12-04')
    assert.equal(result.rows[0]?.[5], '01:02:03.1234567')
    assert.equal(result.rows[0]?.[6], '2026-12-04 01:02:03.1234567')
    assert.equal(result.rows[0]?.[7], '2026-12-04 10:02:03.1234567+09:00')
  })

  test('catalog schemas, views, ordered columns, indexes, foreign keys, and DDL', async () => {
    assert.ok((await sqlserver.introspect.schemas(session)).schemas.some(item => item.name === schema))
    const objects = await sqlserver.introspect.objects(session, schema)
    assert.ok(objects.tables.some(item => item.name === 'sample' && item.comment === 'table comment'))
    assert.ok(objects.views.some(item => item.name === 'sample_view'), JSON.stringify(objects))
    const detail = await sqlserver.introspect.columns(session, ref)
    assert.deepEqual(detail.columns.map(column => column.ordinal), Array.from({ length: 13 }, (_, index) => index + 1))
    assert.equal(detail.columns.find(column => column.name === 'label')?.comment, 'label comment')
    assert.equal(detail.columns.find(column => column.name === 'score')?.default, '((0))')
    assert.ok(detail.indexes.some(index => index.primary && index.columns.includes('id')))
    assert.ok(detail.indexes.some(index => index.name === 'sample_label_idx'))
    assert.equal(detail.foreignKeys.length, 1)
    assert.deepEqual(detail.foreignKeys[0] && {
      columns: detail.foreignKeys[0].columns,
      refSchema: detail.foreignKeys[0].refSchema,
      refTable: detail.foreignKeys[0].refTable,
      refColumns: detail.foreignKeys[0].refColumns
    }, { columns: ['parent_id'], refSchema: schema, refTable: 'parent', refColumns: ['id'] })
    const ddl = await sqlserver.introspect.ddl(session, schema, 'sample', 'table')
    for (const part of ['CREATE TABLE [dbx_sql_it].[sample]', 'PRIMARY KEY', 'UNIQUE', 'FOREIGN KEY', 'CREATE INDEX [sample_label_idx]', 'decimal(20,5)', 'table comment']) {
      assert.ok(ddl.includes(part), part)
    }
    assert.match(await sqlserver.introspect.ddl(session, schema, 'sample_view', 'view'), /CREATE VIEW.*sample_view.* AS /s)
    assert.ok((await sqlserver.introspect.completion(session, [schema], 10))[schema]?.sample?.includes('parent_id'))
    assert.equal(await sqlserver.introspect.estimatedCount(session, ref), 3)
  })

  test('table paging, count, filters, search, and sorting execute on the server', async () => {
    const detail = await sqlserver.introspect.columns(session, ref)
    const query: TableQuery = {
      ...ref, columns: detail.columns, filters: [{ column: 'score', filter: { op: 'ge', value: '10' } }],
      search: 'alpha', where: '[id] < 4', sort: [{ column: 'id', dir: 'asc' }]
    }
    const page = sqlserver.pageSql({ ...query, offset: 0, limit: 1 })
    assert.deepEqual(rows(await execute(page.sql, page.params)).rows.map(row => row[0]), [3])
    const count = sqlserver.countSql(query)
    assert.equal(Number(rows(await execute(count.sql, count.params)).rows[0]?.[0]), 1)
  })

  test('read-only intent permits metadata and cancellation uses TDS attention', async () => {
    const readOnly = await sqlserver.open({ ...target, readOnly: true })
    try {
      assert.equal(rows(await readOnly.execute('SELECT 1', { maxRows: 1 })).rows[0]?.[0], 1)
      const running = readOnly.execute("WAITFOR DELAY '00:00:05'; SELECT 1", { maxRows: 1 })
      await new Promise(resolve => setTimeout(resolve, 100))
      await readOnly.cancel()
      await assert.rejects(running, error => sqlserver.describeError(error).code === 'cancelled')
    } finally { await readOnly.close() }
  })
})
