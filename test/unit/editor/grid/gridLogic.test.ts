import assert from 'node:assert/strict'
import test from 'node:test'
import type { Cell, Column } from '../../../../src/shared/model.ts'
import type { GridPage, GridSource } from '../../../../src/editor/grid/types.ts'
import {
  PageCache,
  aggregateSelection,
  aggregateSelectionFromMap,
  cycleSort,
  createSelection,
  estimateColumnWidths,
  reduceFilterDraft,
  selectedCells,
  selectedRows,
  selectCell,
  selectRow,
  selectAllLoaded,
  selectionToTsv,
  selectionToTsvFromMap
} from '../../../../src/editor/grid/gridLogic.ts'
import { formatAggregateValues, isNumericColumnType } from '../../../../src/editor/grid/aggregate.ts'

function source(rows: Cell[][], calls: number[] = []): GridSource {
  const columns: Column[] = [{ name: 'id', type: 'integer' }, { name: 'amount', type: 'numeric' }]
  return {
    columns,
    async load(offset, limit): Promise<GridPage> {
      calls.push(offset)
      return { rows: rows.slice(offset, offset + limit), total: rows.length, hasMore: offset + limit < rows.length }
    },
    async cell(row, col) {
      return { value: String(rows[row]?.[col] ?? ''), kind: 'text' }
    }
  }
}

test('page cache deduplicates in-flight loads and evicts the least recently used page', async () => {
  const calls: number[] = []
  const cache = new PageCache(source([[1, '1'], [2, '2'], [3, '3'], [4, '4'], [5, '5']], calls), 2, 2)
  await Promise.all([cache.getPage(0), cache.getPage(0)])
  await cache.getPage(1)
  await cache.getPage(2)
  await cache.getPage(0)
  assert.deepEqual(calls, [0, 2, 4, 0])
})

test('page cache invalidates loaded pages when its source object changes', async () => {
  const firstCalls: number[] = []
  const nextCalls: number[] = []
  const first = source([[1, 'old']], firstCalls)
  const cache = new PageCache(first, 10)
  assert.equal((await cache.getRow(0))?.[1], 'old')
  cache.setSource(source([[1, 'new']], nextCalls))
  assert.equal((await cache.getRow(0))?.[1], 'new')
  assert.deepEqual(firstCalls, [0])
  assert.deepEqual(nextCalls, [0])
})

test('page cache fills short result pages using the filtered total', async () => {
  const rows: Cell[][] = Array.from({ length: 6 }, (_, index) => [index])
  const calls: Array<[number, number]> = []
  const resultSource: GridSource = {
    columns: [{ name: 'id', type: 'integer' }],
    async load(offset, limit) {
      calls.push([offset, limit])
      return { rows: rows.slice(offset, offset + Math.min(limit, 2)), total: rows.length, hasMore: false }
    },
    async cell() { return { value: null, kind: 'text' } }
  }
  const cache = new PageCache(resultSource, 4)

  const firstPage = await cache.getPage(0)
  const secondPage = await cache.getPage(1)

  assert.deepEqual(firstPage.rows, rows.slice(0, 4))
  assert.equal(firstPage.hasMore, true)
  assert.deepEqual(secondPage.rows, rows.slice(4))
  assert.equal(secondPage.hasMore, false)
  assert.deepEqual(calls, [[0, 4], [2, 2], [4, 4]])
})

test('page cache fills short table pages when the source reports more rows', async () => {
  const rows: Cell[][] = Array.from({ length: 6 }, (_, index) => [index])
  const calls: Array<[number, number]> = []
  const tableSource: GridSource = {
    columns: [{ name: 'id', type: 'integer' }],
    async load(offset, limit) {
      calls.push([offset, limit])
      const pageRows = rows.slice(offset, offset + Math.min(limit, 2))
      return { rows: pageRows, total: null, hasMore: offset + pageRows.length < rows.length }
    },
    async cell() { return { value: null, kind: 'text' } }
  }
  const cache = new PageCache(tableSource, 4)

  const firstPage = await cache.getPage(0)
  const secondPage = await cache.getPage(1)

  assert.deepEqual(firstPage.rows, rows.slice(0, 4))
  assert.equal(firstPage.hasMore, true)
  assert.deepEqual(secondPage.rows, rows.slice(4))
  assert.equal(secondPage.hasMore, false)
  assert.deepEqual(calls, [[0, 4], [2, 2], [4, 4]])
})

test('page cache rejects an empty page that claims more rows exist', async () => {
  const emptySource: GridSource = {
    columns: [],
    async load() { return { rows: [], total: 3, hasMore: true } },
    async cell() { return { value: null, kind: 'text' } }
  }
  const cache = new PageCache(emptySource, 4)

  await assert.rejects(cache.getPage(0), /returned no rows while more rows are available/)
})

test('selection model supports rectangles, row ranges, and all loaded rows', () => {
  const cellSelection = selectCell(selectCell(createSelection(), 1, 1), 3, 2, true)
  assert.deepEqual(selectedCells(cellSelection, 5, 4), [
    { row: 1, col: 1 }, { row: 1, col: 2 },
    { row: 2, col: 1 }, { row: 2, col: 2 },
    { row: 3, col: 1 }, { row: 3, col: 2 }
  ])

  const rowSelection = selectRow(selectRow(createSelection(), 2), 5, true)
  assert.deepEqual(selectedRows(rowSelection, 8), [2, 3, 4, 5])
  assert.deepEqual(selectedRows(selectAllLoaded(createSelection()), 4), [0, 1, 2, 3])
  assert.deepEqual(selectedRows(selectAllLoaded(createSelection(), [0, 3]), 8), [0, 3])
})

test('selection TSV includes only selected cells and can add column names', () => {
  const selection = selectCell(selectCell(createSelection(), 0, 0), 1, 1, true)
  const rows: Cell[][] = [['one', 'a\tb'], ['two', null]]
  assert.equal(selectionToTsv(rows, selection, [{ name: 'name', type: 'text' }, { name: 'note', type: 'text' }]), 'one\t"a\tb"\ntwo\tNULL')
  assert.equal(selectionToTsv(rows, selection, [{ name: 'name', type: 'text' }, { name: 'note', type: 'text' }], true), 'name\tnote\none\t"a\tb"\ntwo\tNULL')
})

test('sparse page selections copy and aggregate without a dense row buffer', () => {
  const selection = selectAllLoaded(createSelection(), [0, 199])
  const rows = new Map<number, Cell[]>([[0, ['0.10']], [199, ['0.20']]])
  const columns = [{ name: 'amount', type: 'numeric' }]
  assert.equal(selectionToTsvFromMap(rows, selection, 200, columns), '0.10\n0.20')
  assert.deepEqual(aggregateSelectionFromMap(rows, selection, 200, 1), {
    count: 2, numericCount: 2, loadedCount: 2, partial: false, scale: 2, sum: '0.3', average: '0.15', min: '0.1', max: '0.2'
  })
})

test('selection aggregate sums decimal values without floating point drift', () => {
  const selection = selectCell(selectCell(createSelection(), 0, 0), 2, 0, true)
  assert.deepEqual(aggregateSelection([['0.10'], ['0.20'], ['0.30']], selection), {
    count: 3, numericCount: 3, scale: 2, sum: '0.6', average: '0.2', min: '0.1', max: '0.3'
  })
})

test('selection aggregate reports when selected rows are outside the loaded cache', () => {
  const selection = selectCell(selectCell(createSelection(), 0, 0), 1, 0, true)
  assert.deepEqual(aggregateSelection([['2'], [null]], selection, new Set([0])), {
    count: 2, numericCount: 1, scale: 0, sum: '2', average: '2', min: '2', max: '2', loadedCount: 1, partial: true
  })
})

test('aggregate display groups values, preserves declared scale and rounds averages by column scale', () => {
  assert.deepEqual(formatAggregateValues({
    count: 2,
    numericCount: 2,
    scale: 12,
    sum: '7254406.414285714286',
    average: '3627203.207142857143',
    min: '3627203.207142857143',
    max: '3627203.207142857143'
  }, ['numeric(20,2)']), {
    sum: '7,254,406.41',
    average: '3,627,203.2071',
    min: '3,627,203.21',
    max: '3,627,203.21'
  })
})

test('aggregate display limits integer averages to two decimals without changing exact sums', () => {
  assert.deepEqual(formatAggregateValues({
    count: 2,
    numericCount: 2,
    scale: 0,
    sum: '7254406',
    average: '3627203.207142857143',
    min: '3627203',
    max: '3627204'
  }, ['int8']), {
    sum: '7,254,406',
    average: '3,627,203.21',
    min: '3,627,203',
    max: '3,627,204'
  })
})

test('numeric column types cover PostgreSQL, MySQL and Oracle names', () => {
  for (const type of [
    'int2', 'int4', 'int8', 'smallint', 'integer', 'bigint', 'numeric(20,4)', 'decimal(12,2)',
    'float4', 'float8', 'real', 'double precision', 'money', 'TINYINT', 'MEDIUMINT', 'INT', 'BIGINT',
    'DECIMAL', 'FLOAT', 'DOUBLE', 'NUMBER', 'NUMBER(10,2)', 'BINARY_FLOAT', 'BINARY_DOUBLE'
  ]) {
    assert.equal(isNumericColumnType(type), true, type)
  }
  for (const type of ['text', 'varchar(20)', 'timestamp with time zone', 'bytea']) {
    assert.equal(isNumericColumnType(type), false, type)
  }
})

test('sort cycles asc, desc, none and shift-click adds a secondary sort', () => {
  assert.deepEqual(cycleSort([], 0), [{ column: 0, dir: 'asc' }])
  assert.deepEqual(cycleSort([{ column: 0, dir: 'asc' }], 0), [{ column: 0, dir: 'desc' }])
  assert.deepEqual(cycleSort([{ column: 0, dir: 'desc' }], 0), [])
  assert.deepEqual(cycleSort([{ column: 0, dir: 'asc' }], 1, true), [
    { column: 0, dir: 'asc' }, { column: 1, dir: 'asc' }
  ])
  assert.deepEqual(cycleSort([{ column: 0, dir: 'asc' }, { column: 1, dir: 'asc' }], 0, true), [
    { column: 0, dir: 'desc' }, { column: 1, dir: 'asc' }
  ])
  assert.deepEqual(cycleSort([{ column: 0, dir: 'desc' }, { column: 1, dir: 'asc' }], 0, true), [
    { column: 1, dir: 'asc' }
  ])
})

test('filter draft reducer commits debounced column and search input', () => {
  const initial = { filter: { columns: {}, search: '' }, draftColumns: {}, draftSearch: '' }
  const draft = reduceFilterDraft(initial, { type: 'column-input', column: 1, value: '>= 18' })
  assert.deepEqual(draft.filter.columns, {})
  assert.deepEqual(reduceFilterDraft(draft, { type: 'commit-column', column: 1 }).filter.columns, { 1: '>= 18' })
  const searchDraft = reduceFilterDraft(initial, { type: 'search-input', value: 'mira' })
  assert.equal(reduceFilterDraft(searchDraft, { type: 'commit-search' }).filter.search, 'mira')
})

test('width estimation uses headers and first-page values within clamps', () => {
  assert.deepEqual(estimateColumnWidths(
    [{ name: 'id', type: 'integer' }, { name: 'description', type: 'text' }],
    [[1, 'short'], [2, 'a considerably longer cell']], 72, 220
  ), [72, 220])
})
