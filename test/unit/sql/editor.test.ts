import assert from 'node:assert/strict'
import { test } from 'node:test'
import { quoteIdent, statementsAt } from '../../../src/shared/sql/index.ts'
import type { Dialect, Statement } from '../../../src/shared/sql/index.ts'

type CursorCase = [
  name: string, dialect: Dialect, sql: string, from: number, to: number, expected: Statement[],
]

const script = '  SELECT 1;\n  SELECT 2;\n'
const first: Statement = { text: 'SELECT 1', start: 2, end: 10 }
const second: Statement = { text: 'SELECT 2', start: 14, end: 22 }

const cases: CursorCase[] = [
  ['empty', 'postgres', '', 0, 0, []],
  ['leading whitespace', 'postgres', script, 1, 1, []],
  ['first statement start', 'postgres', script, 2, 2, [first]],
  ['first statement interior', 'postgres', script, 6, 6, [first]],
  ['first terminator', 'postgres', script, 10, 10, [first]],
  ['between statements', 'postgres', script, 12, 12, [first]],
  ['second statement start', 'postgres', script, 14, 14, [second]],
  ['second statement interior', 'postgres', script, 18, 18, [second]],
  ['after last statement', 'postgres', script, script.length, script.length, [second]],
  ['select whole script', 'postgres', script, 0, script.length, [first, second]],
  ['select part of one statement', 'postgres', script, 9, 10, [{ text: '1', start: 9, end: 10 }]],
  ['select second statement', 'postgres', script, 11, 23, [second]],
  ['reverse selection', 'postgres', script, 23, 11, [second]],
  ['select whitespace', 'mysql', script, 11, 14, []],
  ['comments only', 'postgres', '-- comment;', 4, 4, []],
  ['empty terminators', 'mysql', ';;', 2, 2, []],
  ['caret inside Oracle block', 'oracle', 'BEGIN NULL; END;\n/\n', 11, 11, [{ text: 'BEGIN NULL; END;', start: 0, end: 16 }]],
  ['caret on MySQL delimiter', 'mysql', 'DELIMITER $$\nSELECT 1$$', 22, 22, [{ text: 'SELECT 1', start: 13, end: 21 }]],
  ['selection with JS unicode offset', 'oracle', "SELECT '😀';\nSELECT 2;", 13, 22, [{ text: 'SELECT 2', start: 13, end: 21 }]],
  ['selection with Oracle slash', 'oracle', '  BEGIN NULL; END;\n/\nSELECT 1;', 2, 20, [{ text: 'BEGIN NULL; END;', start: 2, end: 18 }]],
]

for (const [name, dialect, sql, from, to, expected] of cases) {
  test(`statementsAt: ${name}`, () => {
    const result = statementsAt(sql, dialect, { from, to })
    assert.deepEqual(result, expected)
    for (const { text, start, end } of result) {
      assert.equal(sql.slice(start, end), text)
    }
  })
}

const identifiers: [Dialect, string, string][] = [
  ['postgres', 'table', '"table"'],
  ['postgres', 'a"b', '"a""b"'],
  ['postgres', '스키마😀', '"스키마😀"'],
  ['postgres', 'schema.table', '"schema.table"'],
  ['oracle', 'NAME', '"NAME"'],
  ['oracle', 'a""b', '"a""""b"'],
  ['oracle', '', '""'],
  ['mysql', 'select', '`select`'],
  ['mysql', 'a`b', '`a``b`'],
  ['mysql', 'a"b', '`a"b`'],
  ['mysql', 'with spaces', '`with spaces`'],
  ['sqlserver', 'a]b', '[a]]b]'],
  ['sqlserver', 'schema.table', '[schema.table]'],
  ['clickhouse', 'a`b', '`a``b`'],
  ['clickhouse', 'with spaces', '`with spaces`'],
]

for (const [dialect, name, expected] of identifiers) {
  test(`quoteIdent ${dialect}: ${JSON.stringify(name)}`, () => {
    assert.equal(quoteIdent(name, dialect), expected)
  })
}
