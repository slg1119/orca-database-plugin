import assert from 'node:assert/strict'
import { test } from 'node:test'
import { classify, isDangerous, unlocksWrites } from '../../../src/shared/sql/index.ts'
import type { Dialect, StatementKind } from '../../../src/shared/sql/index.ts'

type ClassificationCase = [Dialect, string, StatementKind]

const classifications: ClassificationCase[] = [
  ['postgres', 'select 1', 'read'],
  ['postgres', '/* select */ -- comment\n((SELECT 1))', 'read'],
  ['postgres', 'WITH c AS (SELECT 1) SELECT * FROM c', 'read'],
  ['postgres', 'WITH c AS (INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM c', 'write'],
  ['postgres', 'WITH c AS (UPDATE t SET n=1 RETURNING *) SELECT * FROM c', 'write'],
  ['postgres', 'WITH c AS (DELETE FROM t RETURNING *) SELECT * FROM c', 'write'],
  ['postgres', 'WITH c AS (MERGE INTO t USING u ON false WHEN NOT MATCHED THEN INSERT VALUES(1)) SELECT * FROM c', 'write'],
  ['postgres', "WITH c AS (SELECT 'INSERT', $$DELETE$$, E'MERGE', \"UPDATE\") SELECT * FROM c", 'read'],
  ['postgres', 'WITH c AS (SELECT 1 /* UPDATE */ -- DELETE\n) SELECT * FROM c', 'read'],
  ['postgres', 'WITH c AS (SELECT updated, update_count FROM t) SELECT * FROM c', 'read'],
  ['postgres', 'SHOW search_path', 'read'],
  ['postgres', 'VALUES (1)', 'read'],
  ['postgres', 'TABLE t', 'read'],
  ['postgres', 'EXPLAIN UPDATE t SET n = 1', 'read'],
  ['postgres', 'EXPLAIN ANALYZE UPDATE t SET n = 1', 'write'],
  ['postgres', 'EXPLAIN ANALYZE SELECT * FROM t', 'read'],
  ['postgres', 'EXPLAIN (ANALYZE, BUFFERS) DELETE FROM t', 'write'],
  ['postgres', 'EXPLAIN (ANALYZE FALSE) DELETE FROM t', 'read'],
  ['postgres', 'EXPLAIN (COSTS OFF) SELECT * FROM t', 'read'],
  ['postgres', 'SELECT * INTO new_table FROM t', 'write'],
  ['postgres', 'SELECT * INTO TEMP TABLE tmp FROM t', 'write'],
  ['postgres', 'SELECT * FROM t FOR UPDATE', 'write'],
  ['postgres', 'SELECT * FROM t FOR /* row lock */ UPDATE', 'write'],
  ['postgres', "SELECT 'FOR UPDATE', 'INTO' FROM t", 'read'],
  ['postgres', 'SELECT "INTO", "FOR UPDATE" FROM t', 'read'],
  ['postgres', 'SELECT * FROM t /* FOR UPDATE */', 'read'],
  ['postgres', 'SET search_path TO public', 'session'],
  ['postgres', 'RESET search_path', 'session'],
  ['postgres', 'BEGIN', 'transaction'],
  ['postgres', 'START TRANSACTION', 'transaction'],
  ['postgres', 'COMMIT', 'transaction'],
  ['postgres', 'ROLLBACK TO SAVEPOINT s', 'transaction'],
  ['postgres', 'SAVEPOINT s', 'transaction'],
  ['postgres', 'RELEASE SAVEPOINT s', 'transaction'],
  ['postgres', 'INSERT INTO t VALUES (1)', 'write'],
  ['postgres', 'UPDATE t SET n = 1', 'write'],
  ['postgres', 'DELETE FROM t', 'write'],
  ['postgres', 'MERGE INTO t USING u ON false WHEN NOT MATCHED THEN INSERT VALUES(1)', 'write'],
  ['postgres', 'CALL p()', 'write'],
  ['postgres', 'DO $$BEGIN NULL; END$$', 'write'],
  ['postgres', 'COPY t TO STDOUT', 'write'],
  ['postgres', 'CREATE TABLE t (n int)', 'ddl'],
  ['postgres', 'ALTER TABLE t ADD COLUMN n int', 'ddl'],
  ['postgres', 'DROP TABLE t', 'ddl'],
  ['postgres', 'TRUNCATE t', 'ddl'],
  ['postgres', 'GRANT SELECT ON t TO u', 'ddl'],
  ['postgres', 'REVOKE SELECT ON t FROM u', 'ddl'],
  ['postgres', "COMMENT ON TABLE t IS 'test'", 'ddl'],
  ['postgres', 'VACUUM', 'unknown'],
  ['postgres', 'START SOMETHING', 'unknown'],
  ['postgres', '/* nothing */ -- nothing', 'unknown'],
  ['postgres', '', 'unknown'],
  ['mysql', 'SHOW TABLES', 'read'],
  ['mysql', 'DESCRIBE t', 'read'],
  ['mysql', 'DESC t', 'read'],
  ['mysql', 'EXPLAIN SELECT * FROM t', 'read'],
  ['mysql', 'WITH c AS (SELECT `DELETE` FROM t) SELECT * FROM c', 'read'],
  ['mysql', '# UPDATE\nSELECT 1', 'read'],
  ['mysql', 'USE db', 'session'],
  ['mysql', 'SET @x = 1', 'session'],
  ['mysql', 'BEGIN', 'transaction'],
  ['mysql', 'START TRANSACTION', 'transaction'],
  ['mysql', 'REPLACE INTO t VALUES (1)', 'write'],
  ['mysql', "LOAD DATA INFILE 'x' INTO TABLE t", 'write'],
  ['mysql', 'EXECUTE prepared', 'write'],
  ['mysql', 'SELECT * FROM t FOR UPDATE', 'write'],
  ['mysql', 'RENAME TABLE a TO b', 'ddl'],
  ['oracle', 'BEGIN NULL; END;', 'unknown'],
  ['oracle', 'DECLARE x NUMBER; BEGIN NULL; END;', 'unknown'],
  ['oracle', 'ALTER SESSION SET CURRENT_SCHEMA = u', 'session'],
  ['oracle', "WITH c AS (SELECT q'[UPDATE DELETE;]' FROM dual) SELECT * FROM c", 'read'],
  ['oracle', 'SELECT * FROM t FOR UPDATE', 'write'],
  ['oracle', 'EXEC p', 'write'],
  ['oracle', 'EXECUTE p', 'write'],
  ['oracle', 'CREATE OR REPLACE PROCEDURE p AS BEGIN NULL; END;', 'ddl'],
  ['oracle', 'SET TRANSACTION READ ONLY', 'session'],
  ['oracle', 'ROLLBACK', 'transaction'],
]

for (const [dialect, sql, expected] of classifications) {
  test(`classify ${dialect}: ${JSON.stringify(sql)} → ${expected}`, () => {
    assert.equal(classify(sql, dialect), expected)
  })
}

type DangerCase = [Dialect, string, string | null]
const dangerCases: DangerCase[] = [
  ['postgres', 'DROP TABLE t', 'DROP TABLE'],
  ['postgres', '/* note */ drop view v', 'DROP VIEW'],
  ['mysql', 'DROP DATABASE db', 'DROP DATABASE'],
  ['oracle', 'DROP INDEX ix', 'DROP INDEX'],
  ['postgres', 'TRUNCATE t', 'TRUNCATE'],
  ['mysql', 'TRUNCATE TABLE t', 'TRUNCATE'],
  ['postgres', 'UPDATE t SET x=1', 'UPDATE without WHERE'],
  ['postgres', 'DELETE FROM t', 'DELETE without WHERE'],
  ['postgres', 'update t set x=(SELECT x FROM u WHERE id=1)', 'UPDATE without WHERE'],
  ['postgres', "UPDATE t SET x = 'WHERE'", 'UPDATE without WHERE'],
  ['postgres', 'DELETE FROM t /* WHERE id=1 */', 'DELETE without WHERE'],
  ['postgres', 'DELETE FROM t -- WHERE id=1', 'DELETE without WHERE'],
  ['postgres', 'DELETE FROM t WHERE id IN (SELECT id FROM u)', null],
  ['postgres', 'UPDATE t SET x = 1 where id = 1', null],
  ['postgres', '((UPDATE t SET x=1 WHERE id=1))', null],
  ['postgres', 'WITH c AS (SELECT x FROM u WHERE id=1) DELETE FROM t', 'DELETE without WHERE'],
  ['postgres', 'WITH c AS (SELECT x FROM u) UPDATE t SET x=1 WHERE id=1', null],
  ['mysql', 'UPDATE t SET `WHERE` = 1', 'UPDATE without WHERE'],
  ['oracle', "DELETE FROM t /* q'[WHERE]' */", 'DELETE without WHERE'],
  ['postgres', 'ALTER TABLE t DROP COLUMN x', 'ALTER TABLE … DROP'],
  ['mysql', 'ALTER TABLE t ADD COLUMN x INT, DROP COLUMN y', 'ALTER TABLE … DROP'],
  ['postgres', 'ALTER TABLE t ADD COLUMN "DROP" int', null],
  ['postgres', "ALTER TABLE t ADD COLUMN x text DEFAULT 'DROP'", null],
  ['postgres', 'ALTER TABLE t ADD COLUMN x int /* DROP */', null],
  ['postgres', 'SELECT * FROM t', null],
  ['postgres', 'INSERT INTO t VALUES (1)', null],
  ['oracle', 'ALTER SESSION SET CURRENT_SCHEMA = u', null],
]

for (const [dialect, sql, expected] of dangerCases) {
  test(`isDangerous ${dialect}: ${JSON.stringify(sql)}`, () => {
    assert.equal(isDangerous(sql, dialect), expected)
  })
}

type UnlockCase = [Dialect, string, boolean]
const unlockCases: UnlockCase[] = [
  ['postgres', 'SET default_transaction_read_only=off', true],
  ['postgres', 'set default_transaction_read_only TO false', true],
  ['postgres', 'SET DEFAULT_TRANSACTION_READ_ONLY = 0', true],
  ['postgres', "SET SESSION default_transaction_read_only TO 'off'", true],
  ['postgres', 'SET default_transaction_read_only = on', false],
  ['postgres', 'SET default_transaction_read_only TO true', false],
  ['postgres', 'SET default_transaction_read_only = 1', false],
  ['postgres', 'SET /* comment */ SESSION CHARACTERISTICS AS TRANSACTION READ WRITE', true],
  ['postgres', 'SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY', false],
  ['postgres', 'SET TRANSACTION READ WRITE', true],
  ['postgres', 'SET TRANSACTION ISOLATION LEVEL READ COMMITTED, READ WRITE', true],
  ['postgres', 'START TRANSACTION READ WRITE', true],
  ['postgres', 'BEGIN ISOLATION LEVEL SERIALIZABLE, READ WRITE', true],
  ['postgres', 'BEGIN READ ONLY', false],
  ['postgres', 'BEGIN', false],
  ['postgres', "SET application_name = 'READ WRITE'", false],
  ['mysql', 'SET TRANSACTION READ WRITE', true],
  ['mysql', 'SET SESSION TRANSACTION READ WRITE', true],
  ['mysql', 'SET GLOBAL TRANSACTION READ WRITE', true],
  ['mysql', 'SET SESSION TRANSACTION READ ONLY', false],
  ['mysql', 'SET @@session.transaction_read_only = 0', true],
  ['mysql', 'SET session.transaction_read_only=OFF', true],
  ['mysql', 'SET SESSION transaction_read_only = OFF', true],
  ['mysql', 'SET @@SESSION.TRANSACTION_READ_ONLY = 1', false],
  ['mysql', 'START TRANSACTION READ WRITE', true],
  ['mysql', 'START TRANSACTION READ ONLY', false],
  ['oracle', 'SET TRANSACTION READ WRITE', true],
  ['oracle', 'SET TRANSACTION READ ONLY', false],
  ['oracle', 'BEGIN NULL; END;', false],
  ['postgres', 'SELECT 1', false],
]

for (const [dialect, sql, expected] of unlockCases) {
  test(`unlocksWrites ${dialect}: ${JSON.stringify(sql)} → ${expected}`, () => {
    assert.equal(unlocksWrites(sql, dialect), expected)
  })
}
