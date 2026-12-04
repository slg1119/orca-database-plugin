import test from 'node:test'
import assert from 'node:assert/strict'
import oracle, {
  pageSql, countSql, quoteIdent, setSchemaSql, describeError, toRawValue,
  fetchTypeHandler, columnFromMetadata, temporalText, buildConnectionOptions, sessionSetupSql,
  normalizeSql, makeSession,
} from '../../../src/worker/drivers/oracle.ts'
import type { TablePageQuery, ResolvedTarget } from '../../../src/worker/drivers/driver.ts'
import type { OracleConnection, OracleExecuteResult, OracleMetadata } from '../../../src/worker/drivers/oracle/native.ts'

const columns = [
  { name: 'ID', type: 'NUMBER(20,0)' },
  { name: 'TITLE', type: 'VARCHAR2(100)' },
  { name: 'BODY', type: 'CLOB' },
  { name: 'FLAG', type: 'BOOLEAN' },
  { name: 'PAYLOAD', type: 'BLOB' },
  { name: 'AT', type: 'TIMESTAMP(6) WITH TIME ZONE' },
]
const base: TablePageQuery = {
  schema: 'Case"Schema', table: 'T', columns, filters: [], sort: [], offset: 5, limit: 10,
}
const target: ResolvedTarget = {
  host: '127.0.0.1', port: 51521, originalHost: 'db.example.test',
  database: 'FREEPDB1', user: 'dbx', password: 'secret', tls: { mode: 'disable' },
  readOnly: false, purpose: 'meta', connectTimeoutMs: 1500, statementTimeoutMs: 30000,
}
const metadata = (type: string): OracleMetadata => ({
  name: 'VALUE', dbType: { columnTypeName: type }, dbTypeName: type, nullable: true,
})

test('quoteIdent and setSchemaSql preserve exact identifier case and escape quotes', () => {
  assert.equal(quoteIdent('a"b'), '"a""b"')
  assert.equal(setSchemaSql('a"b'), 'ALTER SESSION SET CURRENT_SCHEMA = "a""b"')
})

test('pageSql/countSql build every comparison, null check, where, sort and bind in order', () => {
  const query: TablePageQuery = {
    ...base,
    filters: [
      { column: 'ID', filter: { op: 'eq', value: '9007199254740993' } },
      { column: 'TITLE', filter: { op: 'ne', value: "O'Brien" } },
      { column: 'ID', filter: { op: 'gt', value: '1' } },
      { column: 'ID', filter: { op: 'ge', value: '2' } },
      { column: 'ID', filter: { op: 'lt', value: '9' } },
      { column: 'ID', filter: { op: 'le', value: '8' } },
      { column: 'BODY', filter: { op: 'null' } },
      { column: 'PAYLOAD', filter: { op: 'notnull' } },
    ],
    where: '"ID" > 0 OR "TITLE" IS NULL',
    sort: [{ column: 'ID', dir: 'desc' }, { column: 'TITLE', dir: 'asc' }],
  }
  const from = 'FROM "Case""Schema"."T" t WHERE t."ID" = :1 AND t."TITLE" <> :2 AND t."ID" > :3 AND t."ID" >= :4 AND t."ID" < :5 AND t."ID" <= :6 AND t."BODY" IS NULL AND t."PAYLOAD" IS NOT NULL AND ("ID" > 0 OR "TITLE" IS NULL)'
  const select = `SELECT t."ID", t."TITLE", t."BODY", t."FLAG", t."PAYLOAD", TO_CHAR(t."AT", 'YYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM') AS "AT" `
  const params = ['9007199254740993', "O'Brien", '1', '2', '9', '8']
  assert.deepEqual(pageSql(query), {
    sql: select + from + ' ORDER BY t."ID" DESC, t."TITLE" ASC OFFSET :7 ROWS FETCH NEXT :8 ROWS ONLY',
    params: [...params, 5, 10],
  })
  assert.deepEqual(countSql(query), { sql: 'SELECT COUNT(*) ' + from, params })
})

test('contains escapes LIKE wildcards, searches CLOB and boolean text, skips binary and searches all eligible columns', () => {
  const query: TablePageQuery = { ...base, filters: [
    { column: 'TITLE', filter: { op: 'contains', value: 'a_%' } },
    { column: 'BODY', filter: { op: 'contains', value: 'a_%' } },
    { column: 'PAYLOAD', filter: { op: 'contains', value: 'ignored' } },
  ], search: 'ß' }
  const result = countSql(query)
  assert.equal(result.sql, `SELECT COUNT(*) FROM "Case""Schema"."T" t WHERE UPPER(TO_CHAR(t."TITLE")) LIKE UPPER(:1) ESCAPE '!' AND DBMS_LOB.INSTR(UPPER(t."BODY"), UPPER(:2)) > 0 AND (UPPER(TO_CHAR(t."ID")) LIKE UPPER(:3) ESCAPE '!' OR UPPER(TO_CHAR(t."TITLE")) LIKE UPPER(:4) ESCAPE '!' OR DBMS_LOB.INSTR(UPPER(t."BODY"), UPPER(:5)) > 0 OR CASE WHEN t."FLAG" THEN UPPER(:6) WHEN NOT t."FLAG" THEN UPPER(:7) END LIKE UPPER(:8) ESCAPE '!' OR UPPER(TO_CHAR(t."AT")) LIKE UPPER(:9) ESCAPE '!')`)
  assert.deepEqual(result.params, ['%a!_!%%', 'a_%', '%ß%', '%ß%', 'ß', 'TRUE', 'FALSE', '%ß%', '%ß%'])
})

test('date and timestamp comparisons format the server value before comparing', () => {
  const q: TablePageQuery = { ...base, filters: [
    { column: 'AT', filter: { op: 'ge', value: '2024-01-01 12:34:56.000000 +09:00' } },
  ] }
  assert.deepEqual(countSql(q), {
    sql: `SELECT COUNT(*) FROM "Case""Schema"."T" t WHERE t."AT" >= TO_TIMESTAMP_TZ(:1, 'YYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM')`,
    params: ['2024-01-01 12:34:56.000000 +09:00'],
  })
})

test('paging binds bounds and binary-only search has no false positive', () => {
  assert.deepEqual(pageSql(base), {
    sql: `SELECT t."ID", t."TITLE", t."BODY", t."FLAG", t."PAYLOAD", TO_CHAR(t."AT", 'YYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM') AS "AT" FROM "Case""Schema"."T" t OFFSET :1 ROWS FETCH NEXT :2 ROWS ONLY`, params: [5, 10],
  })
  assert.deepEqual(countSql({ ...base, columns: [{ name: 'PAYLOAD', type: 'RAW(2000)' }], search: 'x' }), {
    sql: 'SELECT COUNT(*) FROM "Case""Schema"."T" t WHERE (1 = 0)', params: [],
  })
})

test('pageSql projects temporal types as server text and keeps predicates on native columns', () => {
  const query: TablePageQuery = {
    ...base,
    columns: [
      { name: 'D', type: 'DATE' },
      { name: 'TS', type: 'TIMESTAMP(9)' },
      { name: 'TZ', type: 'TIMESTAMP(9) WITH TIME ZONE' },
      { name: 'LTZ', type: 'TIMESTAMP(9) WITH LOCAL TIME ZONE' },
      { name: 'N', type: 'NUMBER(20,5)' },
    ],
    filters: [
      { column: 'TS', filter: { op: 'ge', value: '2024-01-02 03:04:05.123456789' } },
    ],
    sort: [{ column: 'TZ', dir: 'desc' }],
    offset: 0,
    limit: 20,
  }
  assert.deepEqual(pageSql(query), {
    sql: `SELECT TO_CHAR(t."D", 'YYYY-MM-DD HH24:MI:SS') AS "D", TO_CHAR(t."TS", 'YYYY-MM-DD HH24:MI:SS.FF9') AS "TS", TO_CHAR(t."TZ", 'YYYY-MM-DD HH24:MI:SS.FF9 TZH:TZM') AS "TZ", TO_CHAR(t."LTZ", 'YYYY-MM-DD HH24:MI:SS.FF9') AS "LTZ", t."N" FROM "Case""Schema"."T" t WHERE t."TS" >= TO_TIMESTAMP(:1, 'YYYY-MM-DD HH24:MI:SS.FF9') ORDER BY t."TZ" DESC OFFSET :2 ROWS FETCH NEXT :3 ROWS ONLY`,
    params: ['2024-01-02 03:04:05.123456789', 0, 20],
  })
  assert.deepEqual(pageSql({ ...query, columns: [] }).sql.startsWith('SELECT t.* FROM '), true)
})

test('describeError maps auth, cancellation, connection, native network and TLS failures', () => {
  const cases = [
    [{ errorNum: 1017, message: 'invalid credential' }, 'auth_failed'],
    [{ code: 'ORA-28000', message: 'account locked' }, 'auth_failed'],
    [{ errorNum: 1013, message: 'user requested cancel' }, 'cancelled'],
    [{ code: 'ORA-12541', message: 'no listener' }, 'network'],
    [{ code: 'ORA-12514', message: 'unknown service' }, 'network'],
    [{ code: 'NJS-503', message: 'connection could not be established' }, 'network'],
    [{ code: 'NJS-510', message: 'connect timeout' }, 'network'],
    [{ code: 'ECONNREFUSED', message: 'refused' }, 'network'],
    [{ code: 'ETIMEDOUT', message: 'timeout' }, 'network'],
    [{ code: 'ENOTFOUND', message: 'not found' }, 'network'],
    [{ code: 'EHOSTUNREACH', message: 'unreachable' }, 'network'],
    [{ code: 'ORA-29024', message: 'certificate validation failure' }, 'tls'],
    [{ code: 'ORA-28759', message: 'failure to open wallet' }, 'tls'],
    [{ code: 'NJS-506', message: 'TLS handshake failure' }, 'tls'],
    [{ code: 'ERR_TLS_CERT_ALTNAME_INVALID', message: 'hostname mismatch' }, 'tls'],
  ] as const
  for (const [error, code] of cases) assert.equal(describeError(error).code, code)
  assert.equal(describeError({ code: 'NJS-503', message: 'socket failed\nNJS-508: invalid certificate' }).code, 'tls')
})

test('server errors retain ORA number and expose a positive zero-based offset', () => {
  assert.deepEqual(describeError({ errorNum: 904, message: 'invalid identifier', offset: 7 }), {
    code: 'driver', message: 'ORA-00904: invalid identifier', position: 7,
  })
  assert.deepEqual(describeError({ code: 'ORA-00933', message: 'ORA-00933: invalid syntax', offset: 0 }), {
    code: 'driver', message: 'ORA-00933: invalid syntax',
  })
})

test('fetch type handlers preserve NUMBER/date/JSON/CLOB text and binary bytes without global settings', () => {
  for (const type of ['NUMBER', 'DATE', 'TIMESTAMP', 'TIMESTAMP WITH TIME ZONE', 'TIMESTAMP WITH LOCAL TIME ZONE', 'JSON']) {
    assert.ok(fetchTypeHandler(metadata(type))?.type.columnTypeName)
  }
  assert.equal(fetchTypeHandler(metadata('CLOB'))?.type.columnTypeName, 'LONG')
  assert.equal(fetchTypeHandler(metadata('NCLOB'))?.type.columnTypeName, 'LONG')
  assert.equal(fetchTypeHandler(metadata('BLOB'))?.type.columnTypeName, 'LONG RAW')
  for (const type of ['BOOLEAN', 'BINARY_FLOAT', 'BINARY_DOUBLE', 'RAW']) assert.equal(fetchTypeHandler(metadata(type)), undefined)
  assert.deepEqual(columnFromMetadata(metadata('NUMBER')), { name: 'VALUE', type: 'NUMBER', nullable: true })
})

test('temporal conversion avoids process-local Date formatting and states Thin timestamp precision', () => {
  const date = new Date(2024, 1, 3, 1, 2, 3, 123)
  assert.equal(temporalText(date, 'DATE'), '2024-02-03 01:02:03')
  assert.equal(temporalText(date, 'TIMESTAMP'), '2024-02-03 01:02:03.123')
  assert.equal(temporalText(date, 'TIMESTAMP WITH TIME ZONE'), '2024-02-02 16:02:03.123 +00:00')
  assert.equal(temporalText(date, 'TIMESTAMP WITH LOCAL TIME ZONE'), '2024-02-02 16:02:03.123 +00:00')
  assert.equal(temporalText(new Date(2024, 1, 3, 1, 2, 3, 0), 'TIMESTAMP'), '2024-02-03 01:02:03')
})

test('toRawValue preserves precision and long text and converts bytes and exotic values to text', () => {
  for (const value of ['9007199254740993', '12345678901234.56789', '2024-02-03 01:02:03.123456 +09:00', '한글'.repeat(3000), '{"x":1}', null, true, 1.5]) {
    assert.equal(toRawValue(value), value)
  }
  assert.deepEqual(toRawValue(Buffer.from([0, 255, 2])), new Uint8Array([0, 255, 2]))
  assert.equal(toRawValue({ x: [1, 2] }), '{"x":[1,2]}')
  assert.equal(toRawValue(new Float32Array([1, 2])), '[1,2]')
  assert.equal(toRawValue(9007199254740993n), '9007199254740993')
})

test('connection options handle EZConnect, SID, verbatim strings, timeout and TCPS wallet modes', () => {
  assert.equal(buildConnectionOptions(target).connectString, '127.0.0.1:51521/FREEPDB1')
  assert.equal(buildConnectionOptions(target).connectTimeout, 2)
  assert.equal(buildConnectionOptions({ ...target, connectString: 'MY_TNS' }).connectString, 'MY_TNS')
  assert.match(String(buildConnectionOptions({ ...target, oracleSid: true }).connectString), /\(SID=FREEPDB1\)/)
  const tls = buildConnectionOptions({ ...target, tls: { mode: 'verify-full', walletDir: '/wallet' } })
  assert.match(String(tls.connectString), /^tcps:\/\/127\.0\.0\.1:51521\/FREEPDB1/)
  assert.equal(tls.walletLocation, '/wallet')
  assert.equal(tls.sslServerDNMatch, true)
  assert.equal(tls.sslServerCertDN, 'CN=db.example.test')
  assert.equal(buildConnectionOptions({ ...target, tls: { mode: 'require' } }).sslServerDNMatch, false)
  assert.equal(buildConnectionOptions({ ...target, tls: { mode: 'verify-ca' } }).sslServerDNMatch, false)
})

test('Oracle readOnly is intentionally enforced by the caller because Oracle has no session setting', () => {
  assert.deepEqual(sessionSetupSql(true), sessionSetupSql(false))
  assert.match(sessionSetupSql(false)[0]!, /NLS_DATE_FORMAT/)
  assert.ok(sessionSetupSql(false).every(sql => !/READ ONLY/i.test(sql)))
})

test('plain SQL trailing semicolon is removed while PL/SQL END; is preserved', () => {
  assert.equal(normalizeSql('SELECT 1 FROM DUAL;  '), 'SELECT 1 FROM DUAL')
  assert.equal(normalizeSql('/* comment */ BEGIN NULL; END;'), '/* comment */ BEGIN NULL; END;')
  assert.equal(normalizeSql('CREATE OR REPLACE PROCEDURE p AS BEGIN NULL; END;'), 'CREATE OR REPLACE PROCEDURE p AS BEGIN NULL; END;')
})

test('execute reads maxRows plus one, closes result sets, and preserves session after cancel', async () => {
  let requested = 0
  let closes = 0
  let breaks = 0
  let finishLong: ((result: OracleExecuteResult) => void) | undefined
  const connection: OracleConnection = {
    oracleServerVersionString: '23.0.0.0.0', callTimeout: 0,
    async execute(sql) {
      if (sql.startsWith('BEGIN')) return await new Promise<OracleExecuteResult>(resolve => { finishLong = resolve })
      if (sql === 'FAIL') throw new Error('secret leaked from simulated server failure')
      if (sql.startsWith('SELECT')) return { resultSet: {
        metaData: [metadata('NUMBER')],
        async getRows(n) { requested = n; return n > 1 ? [['1'], ['2']] : [] },
        async close() { closes++ },
      } }
      return { rowsAffected: 0, statementType: sql.startsWith('CREATE') ? 'CREATE' : 'UPDATE' }
    },
    async breakExecution() { breaks++ }, async close() {},
  }
  const session = makeSession(connection, target)
  assert.deepEqual(await session.execute('SELECT 1 FROM DUAL;', { maxRows: 1 }), {
    kind: 'rows', columns: [{ name: 'VALUE', type: 'NUMBER', nullable: true }], rows: [['1']], truncated: true,
  })
  assert.equal(requested, 2)
  assert.equal(closes, 1)
  await assert.rejects(session.execute('FAIL', { maxRows: 1 }), error => error instanceof Error && !error.message.includes(target.password!))
  assert.deepEqual(await session.execute('CREATE TABLE T (ID NUMBER)', { maxRows: 1 }), { kind: 'ok' })
  assert.deepEqual(await session.execute('UPDATE T SET ID = 1', { maxRows: 1 }), { kind: 'update', affected: 0 })
  const pending = session.execute('BEGIN NULL; END;', { maxRows: 1 })
  await new Promise(resolve => setImmediate(resolve))
  await session.cancel()
  assert.equal(breaks, 1)
  finishLong?.({ rowsAffected: 0 })
  assert.deepEqual(await pending, { kind: 'ok' })
  assert.equal(session.closed, false)
  await session.close()
  assert.equal(session.closed, true)
})

test('the default export implements the Oracle driver identity and contract', () => {
  assert.equal(oracle.id, 'oracle')
  assert.equal(oracle.dialect, 'oracle')
  assert.equal(oracle.defaultPort, 1521)
  assert.equal(oracle.currentSchemaSql, "SELECT SYS_CONTEXT('USERENV','CURRENT_SCHEMA') FROM DUAL")
})
