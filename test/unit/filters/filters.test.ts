import assert from 'node:assert/strict'
import { test } from 'node:test'
import { matchesFilter, parseColumnFilter } from '../../../src/shared/filters.ts'
import type { ColumnFilter, RawValue } from '../../../src/shared/model.ts'

const cases: [string, ColumnFilter | null][] = [
  ['', null], [' \t\n ', null],
  ['=x', { op: 'eq', value: 'x' }],
  [' = X  ', { op: 'eq', value: 'X' }],
  ['!=x', { op: 'ne', value: 'x' }],
  ['>10', { op: 'gt', value: '10' }],
  ['>=10', { op: 'ge', value: '10' }],
  ['<10', { op: 'lt', value: '10' }],
  [' <= 10 ', { op: 'le', value: '10' }],
  ['null', { op: 'null' }],
  [' NuLL ', { op: 'null' }],
  ['!null', { op: 'notnull' }],
  [' !NULL ', { op: 'notnull' }],
  ['=null', { op: 'eq', value: 'null' }],
  ['!=null', { op: 'ne', value: 'null' }],
  ['x null', { op: 'contains', value: 'x null' }],
  ['x', { op: 'contains', value: 'x' }],
  ['  hello world ', { op: 'contains', value: 'hello world' }],
  ['a>b', { op: 'contains', value: 'a>b' }],
  ['=', { op: 'contains', value: '=' }],
  [' != ', { op: 'contains', value: '!=' }],
  ['> ', { op: 'contains', value: '>' }],
  ['>=', { op: 'contains', value: '>=' }],
  ['<', { op: 'contains', value: '<' }],
  ['<=', { op: 'contains', value: '<=' }],
  ['!', { op: 'contains', value: '!' }],
  ['= a  b ', { op: 'eq', value: 'a  b' }],
  ['=0', { op: 'eq', value: '0' }],
  ['!=  -1.5 ', { op: 'ne', value: '-1.5' }],
  ['hello=world', { op: 'contains', value: 'hello=world' }],
]
for (const [input, expected] of cases) {
  test(`parse ${JSON.stringify(input)}`, () => assert.deepEqual(parseColumnFilter(input), expected))
}

const matches: [RawValue, string, boolean][] = [
  [42, '=42.0', true], ['003', '=3', true], ['001', '!=1', false],
  [2, '>10', false], ['10', '>2', true], ['2.5', '>=2.50', true],
  [-1, '<0', true], ['10', '<=10', true], ['1e3', '=1000', true],
  ['abc', '=ABC', false], ['abc', '!=ABC', true], ['abc', '<abd', true],
  ['abc', '>=abd', false], ['abc', '>10', true],
  ['ABC', 'bc', true], ['AbC', 'xyz', false], [1234, '23', true],
  [false, '=false', true], [true, 'TRU', true], [false, '=0', false],
  ['', '=0', false], ['  ', '=0', false], ['Infinity', '=Infinity', true],
  [null, 'null', true], ['', 'null', false], ['null', 'null', false],
  ['', '!null', true], [false, '!null', true], [null, '!null', false],
  [null, '!=0', false], [null, '<x', false], [null, 'nullish', false],
  [new Uint8Array([0xab, 0xcd]), 'BC', true],
  [new Uint8Array([0xab, 0xcd]), '=abcd', true],
  [new Uint8Array(), '!null', true],
]
for (const [value, expression, expected] of matches) {
  test(`matches ${JSON.stringify(value)} against ${JSON.stringify(expression)} → ${expected}`, () => {
    assert.equal(matchesFilter(value, parseColumnFilter(expression)!), expected)
  })
}
