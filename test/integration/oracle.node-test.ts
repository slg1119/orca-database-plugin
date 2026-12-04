import test from 'node:test'
import assert from 'node:assert/strict'
import oracle from '../../src/worker/drivers/oracle.ts'
import type { ResolvedTarget, Session } from '../../src/worker/drivers/driver.ts'
import { createRequire } from 'node:module'
import type { OracleDb } from '../../src/worker/drivers/oracle/native.ts'
import { toTableQuery } from '../../src/worker/handlers/table.ts'

const oracledb = createRequire(import.meta.url)('oracledb') as OracleDb
const schema = 'DBX_ORACLE_IT'
const table = 'DBX_FIXTURE'
const parent = 'DBX_PARENT'
const child = 'DBX_CHILD'
const view = 'DBX_FIXTURE_VIEW'
const matview = 'DBX_FIXTURE_MV'

function target(overrides: Partial<ResolvedTarget> = {}): ResolvedTarget {
  return {
    host: process.env.ORACLE_HOST ?? '127.0.0.1',
    port: Number(process.env.ORACLE_PORT ?? 51521),
    originalHost: process.env.ORACLE_HOST ?? '127.0.0.1',
    database: process.env.ORACLE_SERVICE ?? 'FREEPDB1',
    user: process.env.ORACLE_USER ?? 'dbx',
    password: process.env.ORACLE_PASSWORD ?? 'dbx',
    tls: { mode: 'disable' },
    readOnly: false,
    connectTimeoutMs: 10_000,
    statementTimeoutMs: 30_000,
    purpose: 'test',
    ...overrides,
  }
}

async function exec(session: Session, sql: string, params: unknown[] = []) {
  return session.execute(sql, { maxRows: 100, params })
}

async function dropFixtureObjects(session: Session): Promise<void> {
  for (const [kind, name] of [
    ['MATERIALIZED VIEW', matview],
    ['VIEW', view],
    ['TABLE', child],
    ['TABLE', parent],
    ['TABLE', table],
  ] as const) {
    try {
      await exec(session, `DROP ${kind} "${name}"`)
    } catch {
      // Reruns start by dropping objects that may not yet exist.
    }
  }
}

test('Oracle Thin driver connects, introspects, preserves values, pages, cancels and maps errors', { skip: !process.env.DB_IT }, async t => {
  const systemTarget = target({ user: 'SYSTEM', password: process.env.ORACLE_SYSTEM_PASSWORD ?? 'dbxsys' })
  let system: Session | undefined
  let session: Session | undefined
  let cancelSession: Session | undefined
  const fixturePassword = 'Dbx!' + (await import('node:crypto')).randomBytes(16).toString('hex')
  try {
    system = await oracle.open(systemTarget)
    const active = await system.execute(
      'SELECT SID, SERIAL# FROM V$SESSION WHERE USERNAME=:1',
      { maxRows: 100, params: [schema] },
    )
    if (active.kind === 'rows') {
      for (const [sid, serial] of active.rows) {
        await exec(system, `ALTER SYSTEM KILL SESSION '${sid},${serial}' IMMEDIATE`)
      }
    }
    try {
      await exec(system, `DROP USER "${schema}" CASCADE`)
    } catch {
      // The fixture schema is absent on first run.
    }
    await exec(system, `CREATE USER "${schema}" IDENTIFIED BY "${fixturePassword}"`)
    await exec(system, `GRANT CREATE SESSION, CREATE TABLE, CREATE VIEW, CREATE MATERIALIZED VIEW TO "${schema}"`)
    await exec(system, `ALTER USER "${schema}" QUOTA UNLIMITED ON USERS`)

    session = await oracle.open(target({ user: schema, password: fixturePassword }))
    assert.ok(session.serverVersion)
    await dropFixtureObjects(session)
    await exec(session, `CREATE TABLE "${parent}" ("ID" NUMBER(10,0) CONSTRAINT "PK_DBX_PARENT" PRIMARY KEY)`)
    await exec(session, `INSERT INTO "${parent}" ("ID") VALUES (1)`)
    await exec(session, `CREATE TABLE "${table}" (
      "ID" NUMBER(10,0) CONSTRAINT "PK_DBX_FIXTURE" PRIMARY KEY,
      "BIG_VALUE" NUMBER(19,0),
      "AMOUNT" NUMBER(20,5),
      "TITLE" VARCHAR2(100),
      "BODY" CLOB,
      "OPTIONAL_TEXT" VARCHAR2(100),
      "ACTIVE" BOOLEAN,
      "CREATED_DATE" DATE,
      "CREATED_TS" TIMESTAMP(9),
      "CREATED_TZ" TIMESTAMP(9) WITH TIME ZONE,
      "DOC" JSON,
      "PAYLOAD" BLOB,
      "PARENT_ID" NUMBER(10,0),
      CONSTRAINT "FK_DBX_PARENT" FOREIGN KEY ("PARENT_ID") REFERENCES "${parent}" ("ID")
    )`)
    await exec(session, `CREATE UNIQUE INDEX "UX_DBX_FIXTURE_TITLE" ON "${table}" ("TITLE")`)
    await exec(session, `COMMENT ON TABLE "${table}" IS 'fixture table comment'`)
    await exec(session, `COMMENT ON COLUMN "${table}"."TITLE" IS 'fixture title comment'`)
    await exec(session, `INSERT INTO "${table}" VALUES (
      1, '9007199254740993', '12345678901234.56789', 'alpha-한글',
      :1, NULL, TRUE,
      TO_DATE('2024-02-03 01:02:03', 'YYYY-MM-DD HH24:MI:SS'),
      TO_TIMESTAMP('2024-02-03 01:02:03.123456789', 'YYYY-MM-DD HH24:MI:SS.FF9'),
      TO_TIMESTAMP_TZ('2024-02-03 01:02:03.123456789 +09:00', 'YYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM'),
      JSON(:2), TO_BLOB(HEXTORAW(:3)), 1
    )`, ['x'.repeat(5000), '{"k":"v"}', Buffer.from(Array.from({ length: 300 }, (_, i) => i % 256)).toString('hex')])
    await exec(session, `INSERT INTO "${table}" VALUES (
      2, NULL, 42, 'beta', EMPTY_CLOB(), 'present', FALSE,
      DATE '2024-02-04', TIMESTAMP '2024-02-04 00:00:00',
      TIMESTAMP '2024-02-04 00:00:00 +00:00', JSON('{"k":"other"}'),
      EMPTY_BLOB(), NULL
    )`)
    await exec(session, `CREATE VIEW "${view}" AS SELECT "ID", "TITLE" FROM "${table}"`)
    await exec(session, `CREATE MATERIALIZED VIEW "${matview}" BUILD IMMEDIATE REFRESH COMPLETE ON DEMAND AS SELECT "ID", "TITLE" FROM "${table}"`)

    const schemas = await oracle.introspect.schemas(session)
    assert.ok(schemas.schemas.some(item => item.name === schema && !item.isSystem))
    assert.ok(schemas.schemas.some(item => item.isSystem))
    assert.equal(schemas.current, schema)

    const objects = await oracle.introspect.objects(session, schema)
    assert.ok(objects.tables.some(item => item.name === table && item.comment === 'fixture table comment'))
    assert.ok(objects.views.some(item => item.name === view))
    assert.ok(objects.matviews.some(item => item.name === matview))

    const detail = await oracle.introspect.columns(session, { schema, table })
    assert.ok(detail.columns.find(column => column.name === 'ID')?.isPrimaryKey)
    assert.equal(detail.columns.find(column => column.name === 'TITLE')?.comment, 'fixture title comment')
    assert.ok(detail.columns.find(column => column.name === 'BIG_VALUE')?.type.includes('NUMBER(19,0)'))
    assert.ok(detail.indexes.some(index => index.name === 'UX_DBX_FIXTURE_TITLE' && index.unique))
    assert.ok(detail.indexes.some(index => index.primary))
    assert.ok(detail.foreignKeys.some(key => key.name === 'FK_DBX_PARENT' && key.refTable === parent))

    const orderTable = 'DBX_PAGE_ORDER'
    await exec(session, `CREATE TABLE "${schema}"."${orderTable}" (
      "ID" NUMBER(10,0) CONSTRAINT "PK_DBX_PAGE_ORDER" PRIMARY KEY,
      "NOTE" VARCHAR2(40)
    )`)
    try {
      for (const [id, note] of [[30, 'thirty'], [10, 'ten'], [20, 'twenty']]) {
        await exec(session, `INSERT INTO "${schema}"."${orderTable}" ("ID", "NOTE") VALUES (:1, :2)`, [id, note])
      }
      await exec(session, `UPDATE "${schema}"."${orderTable}" SET "NOTE"='updated' WHERE "ID"=10`)
      const orderDetail = await oracle.introspect.columns(session, { schema, table: orderTable })
      const query = toTableQuery(schema, orderTable, orderDetail.columns, undefined, undefined, orderDetail.indexes)
      assert.deepEqual(query.sort, [{ column: 'ID', dir: 'asc' }])

      const ids: number[] = []
      for (let offset = 0; offset < 3; offset++) {
        const page = oracle.pageSql({ ...query, offset, limit: 1 })
        assert.match(page.sql, /ORDER BY\s+(?:t\.)?"ID"\s+ASC/)
        const result = await session.execute(page.sql, { maxRows: 1, params: page.params })
        assert.equal(result.kind, 'rows')
        if (result.kind === 'rows') ids.push(Number(result.rows[0]?.[0]))
      }
      assert.deepEqual(ids, [10, 20, 30])
      assert.equal(new Set(ids).size, ids.length)
    } finally {
      await exec(session, `DROP TABLE "${schema}"."${orderTable}" PURGE`)
    }

    const ddl = await oracle.introspect.ddl(session, schema, table, 'table')
    assert.ok(ddl.length > 0 && ddl.includes(table))
    const completion = await oracle.introspect.completion(session, [schema], 1)
    assert.equal(Object.values(completion).reduce((n, tables) => n + Object.keys(tables).length, 0), 1)
    assert.ok((completion[schema]?.[table] ?? completion[schema]?.[parent])?.length)
    const estimate = await oracle.introspect.estimatedCount(session, { schema, table })
    assert.ok(estimate === null || typeof estimate === 'number')

    const selected = await exec(session, `SELECT * FROM "${table}" WHERE "ID"=1`)
    assert.equal(selected.kind, 'rows')
    if (selected.kind !== 'rows') throw new Error('expected rows')
    const index = (name: string) => selected.columns.findIndex(column => column.name === name)
    const row = selected.rows[0]!
    assert.equal(row[index('BIG_VALUE')], '9007199254740993')
    assert.equal(row[index('AMOUNT')], '12345678901234.56789')
    assert.equal(row[index('TITLE')], 'alpha-한글')
    assert.equal((row[index('BODY')] as string).length, 5000)
    assert.equal(row[index('OPTIONAL_TEXT')], null)
    assert.equal(row[index('ACTIVE')], true)
    assert.equal(row[index('CREATED_DATE')], '2024-02-03 01:02:03')
    assert.equal(row[index('CREATED_TS')], '2024-02-03 01:02:03.123')
    assert.equal(row[index('CREATED_TZ')], '2024-02-02 16:02:03.123 +00:00')
    assert.equal(row[index('DOC')], '{"k":"v"}')
    assert.ok(row[index('PAYLOAD')] instanceof Uint8Array)
    assert.equal((row[index('PAYLOAD')] as Uint8Array).length, 300)

    const temporalPage = oracle.pageSql({
      schema, table, columns: detail.columns, filters: [{ column: 'ID', filter: { op: 'eq', value: '1' } }],
      sort: [], offset: 0, limit: 1,
    })
    const temporalPageResult = await session.execute(temporalPage.sql, { maxRows: 1, params: temporalPage.params })
    assert.equal(temporalPageResult.kind, 'rows')
    if (temporalPageResult.kind === 'rows') {
      const timestampIndex = temporalPageResult.columns.findIndex(column => column.name === 'CREATED_TS')
      const timestampTzIndex = temporalPageResult.columns.findIndex(column => column.name === 'CREATED_TZ')
      assert.equal(temporalPageResult.rows[0]?.[timestampIndex], '2024-02-03 01:02:03.123456789')
      assert.equal(temporalPageResult.rows[0]?.[timestampTzIndex], '2024-02-03 01:02:03.123456789 +09:00')
    }

    const zero = await exec(session, `SELECT * FROM "${table}" WHERE "ID"=999`)
    assert.equal(zero.kind, 'rows')
    if (zero.kind === 'rows') assert.equal(zero.rows.length, 0)
    const limited = await session.execute(`SELECT "ID" FROM "${table}" ORDER BY "ID"`, { maxRows: 1 })
    assert.equal(limited.kind, 'rows')
    if (limited.kind === 'rows') {
      assert.equal(limited.rows.length, 1)
      assert.equal(limited.truncated, true)
    }
    assert.deepEqual(await exec(session, `UPDATE "${table}" SET "TITLE"="TITLE" WHERE "ID"=1`), { kind: 'update', affected: 1 })
    assert.equal((await exec(session, `CREATE TABLE "DBX_DDL_OK" ("ID" NUMBER)`)).kind, 'ok')
    await exec(session, 'DROP TABLE "DBX_DDL_OK"')

    const pageQuery = (filter: { column: string; filter: { op: 'eq' | 'ne' | 'gt' | 'ge' | 'lt' | 'le' | 'contains'; value: string } | { op: 'null' | 'notnull' } }) => ({
      schema, table, columns: detail.columns, sort: [{ column: 'ID', dir: 'asc' as const }],
      filters: [filter], offset: 0, limit: 10,
    })
    for (const [column, op, value] of [
      ['ID', 'eq', '1'], ['ID', 'ne', '-1'], ['ID', 'gt', '0'], ['ID', 'ge', '1'],
      ['ID', 'lt', '3'], ['ID', 'le', '2'], ['TITLE', 'contains', 'ALPHA'],
      ['OPTIONAL_TEXT', 'null', ''], ['TITLE', 'notnull', ''],
    ] as const) {
      const filter = op === 'null' || op === 'notnull' ? { op } as const : { op, value } as const
      const q = pageQuery({ column, filter })
      const built = oracle.pageSql(q)
      const result = await session.execute(built.sql, { maxRows: 10, params: built.params })
      assert.equal(result.kind, 'rows', `page filter ${op}`)
      const counted = oracle.countSql(q)
      const countResult = await session.execute(counted.sql, { maxRows: 1, params: counted.params })
      assert.equal(countResult.kind, 'rows', `count filter ${op}`)
    }
    const fullQuery = {
      schema, table, columns: detail.columns, filters: [], search: 'alpha',
      where: '"ID" >= 1', sort: [{ column: 'ID', dir: 'desc' as const }], offset: 0, limit: 2,
    }
    const built = oracle.pageSql(fullQuery)
    const searched = await session.execute(built.sql, { maxRows: 3, params: built.params })
    assert.equal(searched.kind, 'rows')
    if (searched.kind === 'rows') assert.equal(searched.rows.length, 1)
    const count = oracle.countSql(fullQuery)
    const counted = await session.execute(count.sql, { maxRows: 1, params: count.params })
    assert.equal(counted.kind, 'rows')
    if (counted.kind === 'rows') assert.equal(Number(counted.rows[0]?.[0]), 1)

    let syntaxError: unknown
    try {
      await session.execute('SELECT FROM', { maxRows: 1 })
      assert.fail('expected an Oracle syntax error')
    } catch (error) {
      syntaxError = error
    }
    const syntaxInfo = oracle.describeError(syntaxError)
    assert.equal(syntaxInfo.code, 'driver')
    assert.ok((syntaxInfo.position ?? 0) > 0, 'Oracle reported a syntax offset')

    const readOnly = await oracle.open(target({ user: schema, password: fixturePassword, readOnly: true }))
    assert.ok(readOnly.serverVersion)
    await readOnly.close()

    cancelSession = await oracle.open(target({ user: schema, password: fixturePassword }))
    const started = Date.now()
    const longQuery = cancelSession.execute(
      'DECLARE total NUMBER := 0; BEGIN FOR i IN 1..100000000 LOOP total := total + MOD(i, 17); END LOOP; END;',
      { maxRows: 1 },
    )
    await new Promise(resolve => setTimeout(resolve, 100))
    await cancelSession.cancel()
    await assert.rejects(longQuery, error => oracle.describeError(error).code === 'cancelled')
    assert.ok(Date.now() - started < 2_000)
    assert.equal((await cancelSession.execute('SELECT 1 AS OK FROM DUAL', { maxRows: 1 })).kind, 'rows')
    await cancelSession.close()
    cancelSession = undefined

    // Thin sends the break promptly; Oracle defers it during DBMS_SESSION.SLEEP until the wait ends.
    const shortSleepSession = await oracle.open(target({ user: schema, password: fixturePassword }))
    const shortSleep = shortSleepSession.execute('BEGIN DBMS_SESSION.SLEEP(0.5); END;', { maxRows: 1 })
    await new Promise(resolve => setTimeout(resolve, 100))
    await shortSleepSession.cancel()
    await assert.rejects(shortSleep, error => oracle.describeError(error).code === 'cancelled')
    await shortSleepSession.close()

    await assert.rejects(
      oracle.open(target({ user: schema, password: 'wrong-password' })),
      error => oracle.describeError(error).code === 'auth_failed',
    )
    await assert.rejects(
      oracle.open(target({ port: 1 })),
      error => oracle.describeError(error).code === 'network',
    )

    await assert.rejects(
      oracle.open(target({ user: schema, password: fixturePassword, tls: { mode: 'require' } })),
      error => ['tls', 'network'].includes(oracle.describeError(error).code),
    )
    const tlsError = oracle.describeError({ code: 'NJS-506', message: 'TCPS TLS handshake failure' })
    assert.equal(tlsError.code, 'tls')
  } finally {
    await cancelSession?.close().catch(() => undefined)
    await session?.close().catch(() => undefined)
    if (system) {
      const active = await system.execute(
        'SELECT SID, SERIAL# FROM V$SESSION WHERE USERNAME=:1',
        { maxRows: 100, params: [schema] },
      ).catch(() => ({ kind: 'ok' as const }))
      if (active.kind === 'rows') {
        for (const [sid, serial] of active.rows) {
          await exec(system, `ALTER SYSTEM KILL SESSION '${sid},${serial}' IMMEDIATE`).catch(() => undefined)
        }
      }
      try {
        await exec(system, `DROP USER "${schema}" CASCADE`)
      } catch {
        // Keep cleanup best effort so the originating assertion is preserved.
      }
      await system.close().catch(() => undefined)
    }
  }
})
