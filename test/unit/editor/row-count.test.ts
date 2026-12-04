import assert from 'node:assert/strict'
import { test } from 'node:test'
import { formatRowCount } from '../../../src/editor/row-count.ts'

test('row count labels use singular for one and plural otherwise', () => {
  assert.equal(formatRowCount(0), '0 rows')
  assert.equal(formatRowCount(1), '1 row')
  assert.equal(formatRowCount(2), '2 rows')
  assert.equal(formatRowCount(1200), '1,200 rows')
})

test('row count labels append descriptors after the correctly pluralized count', () => {
  assert.equal(formatRowCount(1, 'affected'), '1 row affected')
  assert.equal(formatRowCount(2, 'affected'), '2 rows affected')
  assert.equal(formatRowCount(1, 'buffered'), '1 row buffered')
})
