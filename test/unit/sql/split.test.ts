import assert from 'node:assert/strict'
import { test } from 'node:test'
import { splitStatements } from '../../../src/shared/sql/index.ts'
import type { Dialect, Statement } from '../../../src/shared/sql/index.ts'

type Case = [name: string, source: string, ...statements: string[]]

const common: Case[] = [
  ['empty', ''],
  ['whitespace only', ' \t\n\r\n'],
  ['empty statements', ' ; ;\n;'],
  ['single', 'SELECT 1', 'SELECT 1'],
  ['terminated', 'SELECT 1;', 'SELECT 1'],
  ['multiple', 'SELECT 1;SELECT 2;', 'SELECT 1', 'SELECT 2'],
  ['trim whitespace', ' \tSELECT 1 \t ;\n SELECT 2 \r\n ', 'SELECT 1', 'SELECT 2'],
  ['CRLF', 'SELECT 1;\r\n\r\nSELECT 2;\r\n', 'SELECT 1', 'SELECT 2'],
  ['unicode offsets', "SELECT '한글😀';\nSELECT '東京';", "SELECT '한글😀'", "SELECT '東京'"],
  ['single quoted semicolon', "SELECT 'a;b';SELECT 2", "SELECT 'a;b'", 'SELECT 2'],
  ['doubled single quotes', "SELECT 'a'';b';SELECT 2;", "SELECT 'a'';b'", 'SELECT 2'],
  ['double quoted identifier', 'SELECT "a;b" FROM t;SELECT 2', 'SELECT "a;b" FROM t', 'SELECT 2'],
  ['doubled double quotes', 'SELECT "a"";b";SELECT 2', 'SELECT "a"";b"', 'SELECT 2'],
  ['line comment', "-- ; ' \"\nSELECT 1; SELECT 2;", "-- ; ' \"\nSELECT 1", 'SELECT 2'],
  ['line comment after SQL', "SELECT 1 -- ; ' \"\n;SELECT 2", "SELECT 1 -- ; ' \"", 'SELECT 2'],
  ['block comment', "/* ; ' \" */ SELECT 1; SELECT 2;", "/* ; ' \" */ SELECT 1", 'SELECT 2'],
  ['inline block comment', 'SELECT /* ; */ 1;', 'SELECT /* ; */ 1'],
  ['comments only', "-- ; ' \n/* ; \" */; -- ;"],
  ['trailing comments only', 'SELECT 1; /* ignored ; */\n-- ;', 'SELECT 1'],
  ['unterminated string', "SELECT 1; SELECT 'a;b;c", 'SELECT 1', "SELECT 'a;b;c"],
  ['unterminated identifier', 'SELECT "a;b;c', 'SELECT "a;b;c'],
  ['unterminated comment', 'SELECT 1; SELECT /* a;b;c', 'SELECT 1', 'SELECT /* a;b;c'],
  ['unterminated comment only', '/* a;b;c'],
  ['comment marker in string', "SELECT '/* ; -- ';SELECT 2", "SELECT '/* ; -- '", 'SELECT 2'],
  ['repeated statement', 'SELECT 1;\nSELECT 1;\nSELECT 1', 'SELECT 1', 'SELECT 1', 'SELECT 1'],
]

const pgFunction = [
  'CREATE FUNCTION f() RETURNS void AS $$',
  'BEGIN',
  "  RAISE NOTICE 'hello;world';",
  'END;',
  '$$ LANGUAGE plpgsql',
].join('\n')

const postgres: Case[] = [
  ['dollar quote', 'SELECT $$a;b$$;SELECT 2', 'SELECT $$a;b$$', 'SELECT 2'],
  ['tagged dollar quote', "SELECT $my_tag2$';;$$$my_tag2$;SELECT 2", "SELECT $my_tag2$';;$$$my_tag2$", 'SELECT 2'],
  ['different tag inside', 'SELECT $a$x$b$;$a$;SELECT 2', 'SELECT $a$x$b$;$a$', 'SELECT 2'],
  ['unicode dollar tag', 'SELECT $한글$a;b$한글$;SELECT 2', 'SELECT $한글$a;b$한글$', 'SELECT 2'],
  ['case-sensitive tag', 'SELECT $A$x$a$;y$A$;SELECT 2', 'SELECT $A$x$a$;y$A$', 'SELECT 2'],
  ['identifier with dollar', 'SELECT a$b$c;SELECT 2', 'SELECT a$b$c', 'SELECT 2'],
  ['positional parameter', 'SELECT $1;SELECT 2', 'SELECT $1', 'SELECT 2'],
  ['unterminated dollar quote', 'SELECT $$a;b;SELECT 2', 'SELECT $$a;b;SELECT 2'],
  ['function body', pgFunction + ';\nSELECT f();', pgFunction, 'SELECT f()'],
  ['escape string', String.raw`SELECT E'a\';b';SELECT 2`, String.raw`SELECT E'a\';b'`, 'SELECT 2'],
  ['lowercase escape string', String.raw`SELECT e'a\';b';SELECT 2`, String.raw`SELECT e'a\';b'`, 'SELECT 2'],
  ['ordinary string no backslash escape', String.raw`SELECT 'a\';SELECT 2`, String.raw`SELECT 'a\'`, 'SELECT 2'],
  ['nested comments', 'SELECT /* outer ; /* inner */ ; */ 1;SELECT 2', 'SELECT /* outer ; /* inner */ ; */ 1', 'SELECT 2'],
  ['nested comment unclosed', 'SELECT /* /* inner */ ; SELECT 2', 'SELECT /* /* inner */ ; SELECT 2'],
  ['comment without space', '--comment;\r\nSELECT 1;', '--comment;\r\nSELECT 1'],
]

const mysqlTrigger = [
  'CREATE TRIGGER trg BEFORE INSERT ON t FOR EACH ROW',
  'BEGIN',
  "  SET NEW.label = 'a;b';",
  '  SET NEW.n = 1;',
  'END',
].join('\n')

const mysql: Case[] = [
  ['backticks', 'SELECT `a;b`;SELECT 2', 'SELECT `a;b`', 'SELECT 2'],
  ['doubled backticks', 'SELECT `a``;b`;SELECT 2', 'SELECT `a``;b`', 'SELECT 2'],
  ['single backslash escape', String.raw`SELECT 'a\';b';SELECT 2`, String.raw`SELECT 'a\';b'`, 'SELECT 2'],
  ['double backslash escape', String.raw`SELECT "a\";b";SELECT 2`, String.raw`SELECT "a\";b"`, 'SELECT 2'],
  ['escaped backslash', String.raw`SELECT 'a\\';SELECT 2`, String.raw`SELECT 'a\\'`, 'SELECT 2'],
  ['hash comment', "# ; ' \"\nSELECT 1;SELECT 2;", "# ; ' \"\nSELECT 1", 'SELECT 2'],
  ['hash inside quotes', "SELECT '#;';SELECT 2", "SELECT '#;'", 'SELECT 2'],
  ['dash arithmetic', 'SELECT 2--1;SELECT 2', 'SELECT 2--1', 'SELECT 2'],
  ['dash tab comment', '--\t;\nSELECT 1;', '--\t;\nSELECT 1'],
  ['dash EOL comment', '--\nSELECT 1;', '--\nSELECT 1'],
  ['dash EOF comment', '--'],
  ['delimiter trigger', 'DELIMITER $$\n' + mysqlTrigger + '$$\nDELIMITER ;\nSELECT 1;', mysqlTrigger, 'SELECT 1'],
  ['delimiter whitespace CRLF', '  delimiter // \r\nSELECT 1//\r\n\tDELIMITER ;\r\nSELECT 2;', 'SELECT 1', 'SELECT 2'],
  ['delimiter attached to word', 'DELIMITER $$\nSELECT abc$$SELECT def$$', 'SELECT abc', 'SELECT def'],
  ['delimiter in quote', "DELIMITER $$\nSELECT 'a$$b'$$\nDELIMITER ;", "SELECT 'a$$b'"],
  ['delimiter in comment', 'DELIMITER //\n/* // */ SELECT 1//\nDELIMITER ;', '/* // */ SELECT 1'],
  ['delimiter directive in string', "SELECT 'a\nDELIMITER $$\nb';SELECT 2", "SELECT 'a\nDELIMITER $$\nb'", 'SELECT 2'],
  ['delimiter directive in comment', '/*\nDELIMITER $$\n*/SELECT 1;SELECT 2', '/*\nDELIMITER $$\n*/SELECT 1', 'SELECT 2'],
  ['delimiter not own line', 'SELECT DELIMITER;SELECT 2', 'SELECT DELIMITER', 'SELECT 2'],
  ['delimiter only', 'DELIMITER $$\nDELIMITER ;'],
]

const packageSpec = 'CREATE OR REPLACE PACKAGE p AS\n  PROCEDURE f;\nEND p;'
const packageBody = 'CREATE OR REPLACE PACKAGE BODY p AS\n  PROCEDURE f IS BEGIN NULL; END;\nEND p;'

const oracle: Case[] = [
  ['q bracket', "SELECT q'[a';b]' FROM dual;SELECT 2", "SELECT q'[a';b]' FROM dual", 'SELECT 2'],
  ['q brace', "SELECT q'{a';b}' FROM dual;SELECT 2", "SELECT q'{a';b}' FROM dual", 'SELECT 2'],
  ['q paren', "SELECT q'(a';b)' FROM dual;SELECT 2", "SELECT q'(a';b)' FROM dual", 'SELECT 2'],
  ['q angle', "SELECT q'<a';b>' FROM dual;SELECT 2", "SELECT q'<a';b>' FROM dual", 'SELECT 2'],
  ['q custom', "SELECT Q'!a';b!' FROM dual;SELECT 2", "SELECT Q'!a';b!' FROM dual", 'SELECT 2'],
  ['q national', "SELECT nQ'[a';b]' FROM dual;SELECT 2", "SELECT nQ'[a';b]' FROM dual", 'SELECT 2'],
  ['q unterminated', "SELECT q'[a';b;SELECT 2", "SELECT q'[a';b;SELECT 2"],
  ['anonymous block', 'BEGIN\n  NULL;\nEND;\n/\nSELECT 1;', 'BEGIN\n  NULL;\nEND;', 'SELECT 1'],
  ['declare block', 'DECLARE\n  n NUMBER;\nBEGIN NULL; END;\n/', 'DECLARE\n  n NUMBER;\nBEGIN NULL; END;'],
  ['block at EOF', 'BEGIN NULL; END;', 'BEGIN NULL; END;'],
  ['block with comment prefix', '-- note\nBEGIN NULL; END;\n/', '-- note\nBEGIN NULL; END;'],
  ['package spec + body', packageSpec + '\n/\n' + packageBody + '\n  / \r\nSELECT 1;', packageSpec, packageBody, 'SELECT 1'],
  ['procedure', 'CREATE PROCEDURE f AS BEGIN NULL; END;\n/', 'CREATE PROCEDURE f AS BEGIN NULL; END;'],
  ['editionable function', 'CREATE OR REPLACE EDITIONABLE FUNCTION f RETURN NUMBER AS BEGIN RETURN 1; END;\n/', 'CREATE OR REPLACE EDITIONABLE FUNCTION f RETURN NUMBER AS BEGIN RETURN 1; END;'],
  ['noneditionable trigger', 'CREATE NONEDITIONABLE TRIGGER t BEFORE INSERT ON x BEGIN NULL; END;\n/', 'CREATE NONEDITIONABLE TRIGGER t BEFORE INSERT ON x BEGIN NULL; END;'],
  ['type', 'CREATE TYPE t AS OBJECT (n NUMBER);\n/', 'CREATE TYPE t AS OBJECT (n NUMBER);'],
  ['type body', 'CREATE TYPE BODY t AS MEMBER PROCEDURE f IS BEGIN NULL; END; END;\n/', 'CREATE TYPE BODY t AS MEMBER PROCEDURE f IS BEGIN NULL; END; END;'],
  ['ordinary create', 'CREATE TABLE t (n NUMBER);\nSELECT 1;', 'CREATE TABLE t (n NUMBER)', 'SELECT 1'],
  ['slash terminates SQL', 'SELECT 1 FROM dual\r\n \t/ \r\nSELECT 2 FROM dual;', 'SELECT 1 FROM dual', 'SELECT 2 FROM dual'],
  ['slash after semicolon', 'SELECT 1;\n/\nSELECT 2;', 'SELECT 1', 'SELECT 2'],
  ['slash in expression', 'SELECT 2 / 1 FROM dual;', 'SELECT 2 / 1 FROM dual'],
  ['slash in string', "SELECT 'a\n/\nb' FROM dual;", "SELECT 'a\n/\nb' FROM dual"],
  ['slash in comment', '/*\n/\n*/SELECT 1;', '/*\n/\n*/SELECT 1'],
  ['slash only', ' / \r\n/\n'],
]

const sqlite: Case[] = [
  ['bracketed identifier', 'SELECT [a;b] FROM t;SELECT 2', 'SELECT [a;b] FROM t', 'SELECT 2'],
  ['backtick identifier', 'SELECT `a;b` FROM t;SELECT 2', 'SELECT `a;b` FROM t', 'SELECT 2'],
  ['dash comment without whitespace', '--comment;\nSELECT 1;SELECT 2', '--comment;\nSELECT 1', 'SELECT 2'],
  ['multiple results', 'CREATE TABLE t (id INTEGER); INSERT INTO t VALUES (1); SELECT * FROM t;', 'CREATE TABLE t (id INTEGER)', 'INSERT INTO t VALUES (1)', 'SELECT * FROM t']
]

const suites: [Dialect, Case[]][] = [
  ['postgres', postgres], ['mysql', mysql], ['oracle', oracle], ['sqlite', sqlite],
]

for (const [dialect, specific] of suites) {
  for (const [name, source, ...texts] of [...common, ...specific]) {
    test(`${dialect}: ${name}`, () => {
      let offset = 0
      const expected: Statement[] = texts.map((text) => {
        const start = source.indexOf(text, offset)
        assert.ok(start >= offset, 'invalid test fixture')
        const end = start + text.length
        offset = end
        return { text, start, end }
      })
      const result = splitStatements(source, dialect)
      assert.deepEqual(result, expected)
      for (const { text, start, end } of result) {
        assert.equal(source.slice(start, end), text)
      }
    })
  }
}

test('splits a 1 MB, 20k-statement script within 1000 ms', () => {
  const text = "SELECT 'abcdefghijklmnopqrstuvwxyz0123456789abc'"
  const script = (text + ';\n').repeat(20_000)
  assert.ok(script.length >= 1_000_000)
  const before = performance.now()
  const result = splitStatements(script, 'postgres')
  const elapsed = performance.now() - before
  assert.equal(result.length, 20_000)
  assert.deepEqual(result.at(-1), { text, start: script.length - text.length - 2, end: script.length - 2 })
  // This guards against quadratic behaviour, not micro-performance.
  assert.ok(elapsed < 1000, `split took ${elapsed.toFixed(1)} ms`)
})

test('SQL Server: GO on its own line separates batches case-insensitively', () => {
  const source = 'SELECT 1\r\ngO\r\nSELECT 2\nGO\nSELECT 3'
  const result = splitStatements(source, 'sqlserver')
  assert.deepEqual(result.map(({ text }) => text), ['SELECT 1', 'SELECT 2', 'SELECT 3'])
  for (const { text, start, end } of result) assert.equal(source.slice(start, end), text)
})

test('SQL Server: GO inside strings, comments, and bracket identifiers is not a batch separator', () => {
  const source = "SELECT 'first\nGO\nlast';\n-- GO\nSELECT [line\nGO\nname];\nGO\nSELECT 2"
  assert.deepEqual(splitStatements(source, 'sqlserver').map(({ text }) => text), [
    "SELECT 'first\nGO\nlast'", '-- GO\nSELECT [line\nGO\nname]', 'SELECT 2'
  ])
})

test('SQL Server: GO count suffix is left in the batch instead of silently ignored', () => {
  const source = 'SELECT 1\nGO 3\nSELECT 2'
  assert.deepEqual(splitStatements(source, 'sqlserver').map(({ text }) => text), ['SELECT 1\nGO 3\nSELECT 2'])
})
