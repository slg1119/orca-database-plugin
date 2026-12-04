import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import type { TableQuery } from '../../../src/worker/drivers/driver.ts'
import sqlite from '../../../src/worker/drivers/sqlite.ts'
import { resolveSqliteFile } from '../../../src/worker/drivers/sqlite/path.ts'
import { classify } from '../../../src/shared/sql/index.ts'
import type { ResolvedTarget, Session } from '../../../src/worker/drivers/driver.ts'

function target(filePath: string, readOnly = false): ResolvedTarget {
  return {
    host: '', port: 0, originalHost: '', filePath,
    tls: { mode: 'disable' }, readOnly, connectTimeoutMs: 1000, purpose: 'meta'
  }
}

function fixture(t: { after(callback: () => void): void }): { directory: string; file: string } {
  const directory = mkdtempSync(join(tmpdir(), 'orca-db-explorer-sqlite-'))
  const file = join(directory, 'app.sqlite')
  const database = new DatabaseSync(file)
  database.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE parents (id INTEGER PRIMARY KEY, label TEXT NOT NULL);
    CREATE TABLE entries (
      id INTEGER PRIMARY KEY,
      parent_id INTEGER NOT NULL REFERENCES parents(id),
      amount REAL,
      note TEXT,
      data BLOB,
      happened TEXT,
      empty TEXT
    );
    CREATE UNIQUE INDEX entries_parent_unique ON entries(parent_id);
    CREATE VIEW entry_view AS SELECT id, note FROM entries;
    INSERT INTO parents VALUES (1, 'one'), (2, 'two'), (3, 'three');
    INSERT INTO entries VALUES
      (1, 1, 10.5, 'Alpha', X'0001FF', '2026-12-04 09:30:00', NULL),
      (2, 2, 20.25, 'Beta', X'10', '2026-12-04', NULL),
      (3, 3, 30.75, 'Gamma', X'', '2026-12-05', NULL);
  `)
  database.close()
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  return { directory, file }
}

async function query(session: Session, sql: string, params: unknown[] = []) {
  const result = await session.execute(sql, { maxRows: 100_000, params })
  if (result.kind !== 'rows') throw new Error(`Expected rows for ${sql}`)
  return result
}

test('SQLite introspection lists main and attached schemas, tables, views, columns, indexes, foreign keys and DDL', async t => {
  const { directory, file } = fixture(t)
  const attachedFile = join(directory, 'attached.sqlite')
  const attached = new DatabaseSync(attachedFile)
  attached.exec('CREATE TABLE side_table (id INTEGER PRIMARY KEY, value TEXT)')
  attached.close()

  const session = await sqlite.open(target(file))
  try {
    const attach = await session.execute('ATTACH DATABASE ? AS aux', { maxRows: 1, params: [attachedFile] })
    assert.equal(attach.kind, 'ok')
    const schemas = await sqlite.introspect.schemas(session)
    assert.ok(schemas.schemas.some(schema => schema.name === 'main'))
    assert.ok(schemas.schemas.some(schema => schema.name === 'aux'))
    assert.equal(schemas.current, 'main')

    const objects = await sqlite.introspect.objects(session, 'main')
    assert.deepEqual(objects.tables.map(object => object.name), ['entries', 'parents'])
    assert.deepEqual(objects.views.map(object => object.name), ['entry_view'])
    assert.deepEqual((await sqlite.introspect.objects(session, 'aux')).tables.map(object => object.name), ['side_table'])

    const detail = await sqlite.introspect.columns(session, { schema: 'main', table: 'entries' })
    assert.deepEqual(detail.columns.map(column => column.name), ['id', 'parent_id', 'amount', 'note', 'data', 'happened', 'empty'])
    assert.equal(detail.columns[0]?.isPrimaryKey, true)
    assert.equal(detail.columns[1]?.nullable, false)
    assert.ok(detail.indexes.some(index => index.name === 'entries_parent_unique' && index.unique && index.columns[0] === 'parent_id'))
    assert.deepEqual(detail.foreignKeys, [{
      name: 'fk_0', columns: ['parent_id'], refSchema: 'main', refTable: 'parents', refColumns: ['id']
    }])
    assert.match(await sqlite.introspect.ddl(session, 'main', 'entries', 'table'), /CREATE TABLE entries/)
    assert.match(await sqlite.introspect.ddl(session, 'main', 'entry_view', 'view'), /CREATE VIEW entry_view/)
    assert.deepEqual(JSON.parse(JSON.stringify(await sqlite.introspect.completion(session, ['main', 'aux'], 10))), {
      main: {
        entries: ['id', 'parent_id', 'amount', 'note', 'data', 'happened', 'empty'],
        parents: ['id', 'label'],
        entry_view: ['id', 'note']
      },
      aux: { side_table: ['id', 'value'] }
    })
  } finally {
    await session.close()
  }

  // The worker opens metadata and console sessions separately. Attached schemas are restored for
  // later sessions after an ATTACH succeeds in a console.
  const metadataSession = await sqlite.open(target(file))
  try {
    assert.ok((await sqlite.introspect.schemas(metadataSession)).schemas.some(schema => schema.name === 'aux'))
  } finally {
    await metadataSession.close()
  }
})

test('SQLite table SQL supports paging, sorting, bound filters, escaped search and exact counts', async t => {
  const { file } = fixture(t)
  const session = await sqlite.open(target(file))
  try {
    const tableQuery: TableQuery = {
      schema: 'main', table: 'entries',
      columns: [{ name: 'id', type: 'INTEGER' }, { name: 'note', type: 'TEXT' }],
      filters: [{ column: 'id', filter: { op: 'ge', value: '2' } }],
      search: 'a', sort: [{ column: 'id', dir: 'desc' }]
    }
    const page = sqlite.pageSql({ ...tableQuery, offset: 0, limit: 1 })
    assert.match(page.sql, /FROM "main"\."entries" WHERE "id" >= \? AND \(.+\) ORDER BY "id" DESC LIMIT \? OFFSET \?$/)
    assert.deepEqual(page.params, ['2', '%a%', '%a%', 1, 0])
    const pageResult = await query(session, page.sql, page.params)
    assert.deepEqual(pageResult.rows, [[3, 3, 30.75, 'Gamma', new Uint8Array(0), '2026-12-05', null]])

    const bounded = await query(session, 'SELECT id FROM entries ORDER BY id', [])
    assert.equal(bounded.rows.length, 3)
    const limited = await session.execute('SELECT id FROM entries ORDER BY id', { maxRows: 1 })
    assert.equal(limited.kind, 'rows')
    if (limited.kind === 'rows') {
      assert.deepEqual(limited.rows, [[1]])
      assert.equal(limited.truncated, true)
    }

    const count = sqlite.countSql(tableQuery)
    assert.deepEqual(count.params, ['2', '%a%', '%a%'])
    const countResult = await query(session, count.sql, count.params)
    assert.equal(Number(countResult.rows[0]?.[0]), 2)

    const escaped = sqlite.pageSql({
      ...tableQuery, filters: [{ column: 'note', filter: { op: 'contains', value: '%' } }], search: undefined,
      sort: [], offset: 0, limit: 20
    })
    assert.deepEqual(escaped.params, ['%\\%%', 20, 0])
    assert.equal((await query(session, escaped.sql, escaped.params)).rows.length, 0)
  } finally {
    await session.close()
  }
})

test('SQLite values preserve large integers, real numbers, text dates, blobs and nulls', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-db-explorer-sqlite-values-'))
  const file = join(directory, 'values.sqlite')
  t.after(() => rmSync(directory, { recursive: true, force: true }))
  const database = new DatabaseSync(file)
  database.exec('CREATE TABLE values_table (n INTEGER, r REAL, t TEXT, b BLOB, z TEXT, d TEXT)')
  database.prepare('INSERT INTO values_table VALUES (?, ?, ?, ?, ?, ?)').run(
    9007199254740993n, 3.125, 'hello', new Uint8Array([0, 1, 255]), null, '2026-12-04T09:30:00Z'
  )
  database.close()

  const session = await sqlite.open(target(file))
  try {
    const result = await query(session, 'SELECT * FROM values_table')
    const row = result.rows[0]!
    assert.deepEqual(row, ['9007199254740993', 3.125, 'hello', new Uint8Array([0, 1, 255]), null, '2026-12-04T09:30:00Z'])
  } finally {
    await session.close()
  }
})

test('SQLite read-only connections open files read-only and block writes', async t => {
  const { file } = fixture(t)
  const session = await sqlite.open(target(file, true))
  try {
    assert.equal((await query(session, 'SELECT COUNT(*) FROM entries')).rows[0]?.[0], 3)
    await assert.rejects(session.execute('INSERT INTO entries (id, parent_id) VALUES (4, 1)', { maxRows: 1 }), /read.only|readonly|attempt to write/i)
    assert.equal(classify('INSERT INTO entries (id) VALUES (4)', 'sqlite'), 'write')
    assert.equal(classify('PRAGMA user_version = 2', 'sqlite'), 'write')
    assert.equal(classify('PRAGMA table_info(entries)', 'sqlite'), 'read')
  } finally {
    await session.close()
  }
})

test('SQLite cancellation stops row iteration between chunks', async t => {
  const { file } = fixture(t)
  const session = await sqlite.open(target(file))
  try {
    const running = session.execute(
      'WITH RECURSIVE seq(n) AS (VALUES(1) UNION ALL SELECT n + 1 FROM seq WHERE n < 1000000) SELECT n FROM seq',
      { maxRows: 100_000 }
    )
    await new Promise<void>(resolve => setImmediate(resolve))
    await session.cancel()
    await assert.rejects(running, error => (error as { code?: string }).code === 'cancelled')
  } finally {
    await session.close()
  }
})

test('SQLite relative paths resolve against the Orca workspace root and memory databases are shared', async t => {
  const { directory } = fixture(t)
  assert.equal(resolveSqliteFile('data/app.sqlite', directory), resolve(directory, 'data/app.sqlite'))
  const absolute = join(directory, 'absolute.sqlite')
  assert.equal(resolveSqliteFile(absolute, '/ignored'), absolute)
  assert.equal(resolveSqliteFile(':memory:', directory), ':memory:')

  const memoryPath = `file:orca-db-explorer-test-${Date.now()}?mode=memory&cache=shared`
  const first = await sqlite.open(target(memoryPath))
  const second = await sqlite.open(target(memoryPath))
  try {
    await first.execute('CREATE TABLE scratch (value TEXT)', { maxRows: 1 })
    await first.execute("INSERT INTO scratch VALUES ('alive')", { maxRows: 1 })
    assert.deepEqual((await query(second, 'SELECT value FROM scratch')).rows, [['alive']])
  } finally {
    await first.close()
    await second.close()
  }
})
