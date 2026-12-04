import assert from 'node:assert/strict'
import { test } from 'node:test'
import { childTreeLevel, supportsMaterializedViews, treeIndentPx } from '../../../../src/editor/explorer/tree-model.ts'

test('tree levels and row indentation follow nesting depth', () => {
  const levels = [1]
  for (let index = 0; index < 4; index++) levels.push(childTreeLevel(levels.at(-1)!))

  assert.deepEqual(levels, [1, 2, 3, 4, 5])
  assert.deepEqual(levels.map(treeIndentPx), [6, 20, 34, 48, 62])
})

test('materialized view groups are supported by PostgreSQL and Oracle only', () => {
  assert.equal(supportsMaterializedViews('postgres'), true)
  assert.equal(supportsMaterializedViews('oracle'), true)
  assert.equal(supportsMaterializedViews('mysql'), false)
})
