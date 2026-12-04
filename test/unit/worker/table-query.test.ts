import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ColumnInfo, IndexInfo, TableSort } from '../../../src/shared/model.ts'
import { toTableQuery } from '../../../src/worker/handlers/table.ts'

const columns: ColumnInfo[] = [
  { name: 'order_id', type: 'int', ordinal: 1 },
  { name: 'tenant_id', type: 'int', ordinal: 2 },
  { name: 'status', type: 'text', ordinal: 3 }
]
const compositePrimary: IndexInfo[] = [
  { name: 'orders_pkey', columns: ['tenant_id', 'order_id'], unique: true, primary: true }
]

function query(sort?: TableSort, indexes: IndexInfo[] = compositePrimary) {
  return toTableQuery('public', 'orders', columns, sort, undefined, indexes)
}

test('table query uses primary index order by default and as user-sort tie breakers', () => {
  assert.deepEqual(query().sort, [
    { column: 'tenant_id', dir: 'asc' },
    { column: 'order_id', dir: 'asc' }
  ])
  assert.deepEqual(query(undefined, [
    { name: 'orders_pkey', columns: ['order_id'], unique: true, primary: true }
  ]).sort, [{ column: 'order_id', dir: 'asc' }])
  assert.deepEqual(query(undefined, []).sort, [])
  assert.deepEqual(query([{ column: 'status', dir: 'desc' }]).sort, [
    { column: 'status', dir: 'desc' },
    { column: 'tenant_id', dir: 'asc' },
    { column: 'order_id', dir: 'asc' }
  ])
  assert.deepEqual(query([{ column: 'order_id', dir: 'desc' }]).sort, [
    { column: 'order_id', dir: 'desc' },
    { column: 'tenant_id', dir: 'asc' }
  ])
  assert.deepEqual(query([{ column: 'status', dir: 'desc' }], []).sort, [
    { column: 'status', dir: 'desc' }
  ])
})
