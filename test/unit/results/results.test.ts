import assert from 'node:assert/strict'
import { test } from 'node:test'
import { ResultStore } from '../../../src/worker/results.ts'
import type { Column, RawValue, SortSpec } from '../../../src/shared/model.ts'
import { LIMITS, parseAppError } from '../../../src/shared/protocol.ts'

const columns: Column[] = [{ name: 'id', type: 'int' }, { name: 'label', type: 'text' }]
const asc: SortSpec = [{ column: 0, dir: 'asc' }]
const desc: SortSpec = [{ column: 0, dir: 'desc' }]
const meta = { truncated: false }
const pageAll = { offset: 0, limit: 100 }

test('stores columns, source metadata, original rows and pages in input order', () => {
  const store = new ResultStore()
  const data: RawValue[][] = [[3, 'three'], [1, 'one'], [2, 'two']]
  const source = { truncated: true, sourceSql: 'select * from t', sourceTable: { schema: 'public', table: 't' } }
  const id = store.add(columns, data, source)
  assert.match(id, /^r-\d+$/)
  assert.ok(store.has(id))
  assert.deepEqual(store.columns(id), columns)
  assert.deepEqual(store.meta(id), source)
  assert.deepEqual(store.page(id, { offset: 1, limit: 1 }), { rows: [[1, 'one']], totalRows: 3, filteredRows: 3 })
  assert.deepEqual(store.page(id, { offset: 3, limit: 1 }), { rows: [], totalRows: 3, filteredRows: 3 })
  assert.deepEqual([...store.rows(id)], data)
  assert.notEqual(store.add(columns, [], meta), id)
})

test('multi-column sorting is stable, numeric across types, with NULL last asc and first desc', () => {
  const store = new ResultStore()
  const data: RawValue[][] = [[null, 'null A'], ['10', 'a'], [2, 'b'], [2, 'a'], [2, 'a2'], [null, 'null B'], ['2', 'a3']]
  const id = store.add(columns, data, meta)
  assert.deepEqual([...store.rows(id, asc)], [data[2], data[3], data[4], data[6], data[1], data[0], data[5]])
  assert.deepEqual([...store.rows(id, desc)], [data[0], data[5], data[1], data[2], data[3], data[4], data[6]])
  const multi: SortSpec = [...asc, { column: 1, dir: 'asc' }]
  assert.deepEqual([...store.rows(id, multi)], [data[3], data[4], data[6], data[2], data[1], data[0], data[5]])
  assert.deepEqual([...store.rows(id)], data)
})

test('string compare applies when both values are not numeric', () => {
  const store = new ResultStore()
  const id = store.add(columns, [['c', 1], ['B', 2], ['a', 3]], meta)
  assert.deepEqual([...store.rows(id, asc)], [['B', 2], ['a', 3], ['c', 1]])
})

test('filters are ANDed with global substring search, applied before sort and offset', () => {
  const store = new ResultStore()
  const data: RawValue[][] = [[1, 'APPLE'], [3, 'apricot'], [2, 'Pear'], [4, 'apple'], [5, null], [6, 'BANANA']]
  const id = store.add(columns, data, meta)
  const filter = { columns: { '0': '>1', '1': 'ap' }, search: 'A' }
  assert.deepEqual(store.page(id, { offset: 1, limit: 1, filter, sort: desc }), {
    rows: [[3, 'apricot']], totalRows: 6, filteredRows: 2
  })
  assert.deepEqual([...store.rows(id, desc, filter)], [[4, 'apple'], [3, 'apricot']])
  assert.deepEqual(store.cell(id, 0, 1, desc, filter), { value: 'apple', kind: 'text' })
  assert.deepEqual(store.page(id, { ...pageAll, filter: { columns: { '1': 'null' } } }), {
    rows: [[5, null]], totalRows: 6, filteredRows: 1
  })
  assert.deepEqual(store.page(id, { ...pageAll, filter: { columns: { '1': ' ' }, search: '6' } }).rows, [[6, 'BANANA']])
  assert.deepEqual(store.page(id, { offset: 0, limit: 10, filter: { search: 'missing' } }), {
    rows: [], totalRows: 6, filteredRows: 0
  })
})

test('page trims previews but cell and rows access full values in filtered order', () => {
  const store = new ResultStore()
  const long = 'q'.repeat(1001) + 'NEEDLE'
  const bytes = new Uint8Array(65).fill(0xab)
  const id = store.add(columns, [[1, long], [2, bytes], [3, null]], meta)
  assert.deepEqual(store.page(id, pageAll).rows, [
    [1, { t: 'trunc', text: 'q'.repeat(1000), length: long.length }],
    [2, { t: 'bin', size: 65, hex: 'ab'.repeat(64) }],
    [3, null]
  ])
  assert.deepEqual(store.cell(id, 0, 1, desc), { value: null, kind: 'text' })
  assert.deepEqual(store.cell(id, 1, 1, desc), { value: 'ab'.repeat(65), kind: 'hex' })
  assert.deepEqual(store.cell(id, 0, 1, asc, { search: 'needle' }), { value: long, kind: 'text' })
  assert.deepEqual([...store.rows(id, undefined, { search: 'ABAB' })], [[2, bytes]])
})

test('page budget counts complete JSON in UTF-8 including escapes and metadata', () => {
  const store = new ResultStore()
  const wideColumns = Array.from({ length: 50 }, (_, i) => ({ name: String(i), type: 'text' }))
  const wideRow = wideColumns.map(() => '한😀"\n'.repeat(300))
  const id = store.add(wideColumns, Array.from({ length: 10 }, () => wideRow), meta)
  const page = store.page(id, pageAll)
  assert.ok(page.rows.length >= 1 && page.rows.length < 10)
  assert.equal(page.totalRows, 10)
  assert.equal(page.filteredRows, 10)
  assert.ok(Buffer.byteLength(JSON.stringify(page)) <= LIMITS.answerBudgetBytes)
  assert.ok(Buffer.byteLength(JSON.stringify({ ...page, rows: [...page.rows, page.rows[0]] })) > LIMITS.answerBudgetBytes)
  const next = store.page(id, { offset: page.rows.length, limit: 1 })
  assert.deepEqual(next.rows, [page.rows[0]])
})

test('even when the first row alone exceeds the answer budget it is returned', () => {
  const store = new ResultStore()
  const wideColumns = Array.from({ length: 1000 }, (_, i) => ({ name: String(i), type: 'text' }))
  const wideRow = wideColumns.map(() => 'x'.repeat(1000))
  const id = store.add(wideColumns, [wideRow, wideRow], meta)
  const page = store.page(id, pageAll)
  assert.equal(page.rows.length, 1)
  assert.ok(Buffer.byteLength(JSON.stringify(page)) > LIMITS.answerBudgetBytes)
  assert.equal(page.totalRows, 2)
})

test('LRU count limit respects page access and default capacity is 20', () => {
  const store = new ResultStore({ maxResults: 2 })
  const a = store.add(columns, [[1, 'a']], meta)
  const b = store.add(columns, [[2, 'b']], meta)
  store.page(a, pageAll)
  const c = store.add(columns, [[3, 'c']], meta)
  assert.ok(store.has(a))
  assert.ok(!store.has(b))
  assert.ok(store.has(c))
  const defaultStore = new ResultStore()
  const ids = Array.from({ length: 21 }, () => defaultStore.add(columns, [], meta))
  assert.ok(!defaultStore.has(ids[0]!))
  for (const id of ids.slice(1)) assert.ok(defaultStore.has(id))
})

test('LRU byte limit counts strings as two bytes per unit, binary bytes and 16 bytes per cell', () => {
  const store = new ResultStore({ maxBytes: 60 })
  const a = store.add(columns, [['abc']], meta) // 22
  const b = store.add(columns, [[new Uint8Array(8)]], meta) // 24
  assert.ok(store.has(a) && store.has(b))
  store.page(a, pageAll)
  const c = store.add(columns, [[false]], meta) // 16, total 62
  assert.ok(store.has(a) && store.has(c))
  assert.ok(!store.has(b))
  const d = store.add(columns, [['x'.repeat(23)]], meta) // 62, exceeds budget alone
  assert.ok(!store.has(a) && !store.has(c) && !store.has(d))
})

test('release frees bytes and unknown IDs report stale consistently', () => {
  const store = new ResultStore({ maxBytes: 48 })
  const a = store.add(columns, [['1234']], meta)
  const b = store.add(columns, [['5678']], meta)
  store.release(a)
  store.release(a)
  const c = store.add(columns, [['abcd']], meta)
  assert.ok(store.has(b) && store.has(c))
  assert.ok(!store.has(a))
  for (const operation of [
    () => store.page(a, pageAll), () => store.cell(a, 0, 0), () => store.rows(a),
    () => store.columns(a), () => store.meta(a)
  ]) {
    assert.throws(operation, error => parseAppError(error).code === 'stale')
  }
})

test('cell responses respect the JSON bridge budget even for escaped or multibyte text', () => {
  const store = new ResultStore()
  const text = '"\\\n\u0000한😀'.repeat(150_000)
  const id = store.add(columns, [[1, text]], meta)
  const answer = store.cell(id, 0, 1)
  assert.equal(answer.kind, 'text')
  assert.ok(answer.value !== null && answer.value.length > 0)
  assert.ok(text.startsWith(answer.value))
  assert.ok(answer.value.length <= 900_000)
  assert.ok(Buffer.byteLength(JSON.stringify(answer)) <= LIMITS.answerBudgetBytes)
  assert.ok(!/[\uD800-\uDBFF]$/.test(answer.value))
})
