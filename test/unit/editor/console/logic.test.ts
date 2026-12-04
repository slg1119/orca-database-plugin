import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { JobState, StatementResult } from '../../../../src/shared/protocol.ts'
import {
  appendHistory,
  mapErrorPosition,
  normalizeMaxRows,
  reduceJobState,
  runQueryWithConfirmation,
  searchHistory,
  selectRunTarget,
} from '../../../../src/editor/console/logic.ts'

test('selectRunTarget keeps statement and selection offsets, and scripts keep the whole text', () => {
  const sql = '  SELECT 1;\n SELECT 2; '
  assert.deepEqual(selectRunTarget(sql, 'postgres', { from: 5, to: 5 }), {
    sql: 'SELECT 1',
    baseOffset: 2,
  })
  assert.deepEqual(selectRunTarget(sql, 'postgres', { from: 2, to: 23 }), {
    sql: 'SELECT 1;\n SELECT 2',
    baseOffset: 2,
  })
  assert.deepEqual(selectRunTarget(sql, 'postgres', { from: 0, to: 0 }, 'script'), {
    sql,
    baseOffset: 0,
  })
  assert.equal(selectRunTarget('  -- comment only', 'postgres', { from: 3, to: 3 }), null)
})

test('mapErrorPosition combines job, statement and zero-based driver offsets', () => {
  assert.equal(mapErrorPosition(14, [7, 20], 3), 24)
  assert.equal(mapErrorPosition(14, [7, 20], undefined), null)
})

test('reduceJobState merges duplicates and ignores stale running updates after completion', () => {
  const first: JobState = {
    jobId: 'j1', consoleId: 'c1', state: 'running', currentIndex: 0,
    statements: [{ index: 0, sql: 'SELECT 1', range: [0, 8], elapsedMs: 0, outcome: null }],
  }
  const doneStatement: StatementResult = {
    index: 0, sql: 'SELECT 1', range: [0, 8], elapsedMs: 10, outcome: { kind: 'ok' },
  }
  const done: JobState = { ...first, state: 'done', currentIndex: 1, statements: [doneStatement] }
  assert.deepEqual(reduceJobState(first, first), first)
  assert.deepEqual(reduceJobState(done, first), done)
  assert.deepEqual(reduceJobState(first, done), done)
})

test('runQueryWithConfirmation confirms once and returns read_only without retrying', async () => {
  const calls: { confirmed: boolean }[] = []
  const confirmCalls: { danger?: boolean; message: string }[] = []
  const result = await runQueryWithConfirmation(
    async (input) => {
      calls.push({ confirmed: input.confirmed })
      if (!input.confirmed) throw Object.assign(new Error('[confirm_required] DROP TABLE users'), { code: 'action_failed' })
      return { jobId: 'j2' }
    },
    { sql: 'DROP TABLE users', confirmed: false },
    async (options) => { confirmCalls.push(options); return true },
  )
  assert.deepEqual(result, { kind: 'started', jobId: 'j2' })
  assert.deepEqual(calls, [{ confirmed: false }, { confirmed: true }])
  assert.equal(confirmCalls[0]?.danger, true)
  assert.match(confirmCalls[0]?.message ?? '', /• DROP TABLE users/)

  let retryCount = 0
  const blocked = await runQueryWithConfirmation(
    async () => {
      retryCount += 1
      throw Object.assign(new Error('[read_only] UPDATE is not allowed'), { code: 'action_failed' })
    },
    { sql: 'UPDATE users SET active = false', confirmed: false },
    async () => true,
  )
  assert.deepEqual(blocked, { kind: 'read_only', message: 'UPDATE is not allowed' })
  assert.equal(retryCount, 1)
})

test('history prepends, deduplicates consecutive SQL, caps, and searches case-insensitively', () => {
  const first = { sql: 'select 1', at: '2026-01-01', elapsedMs: 1, ok: true }
  const duplicate = { sql: 'select 1', at: '2026-01-02', elapsedMs: 2, ok: false }
  const rows = appendHistory([first], duplicate, 2)
  assert.deepEqual(rows, [duplicate])
  const capped = appendHistory(rows, { sql: 'select 2', at: '2026-01-03', elapsedMs: 3, ok: true }, 1)
  assert.deepEqual(capped.map((row) => row.sql), ['select 2'])
  assert.deepEqual(searchHistory([
    { sql: 'select * from users', at: 'x', elapsedMs: 1, ok: true },
    { sql: 'delete from users', at: 'y', elapsedMs: 1, ok: false },
  ], 'FROM USERS').map((row) => row.sql), ['select * from users', 'delete from users'])
})

test('normalizeMaxRows accepts listed values and falls back to the default', () => {
  assert.equal(normalizeMaxRows(1000), 1000)
  assert.equal(normalizeMaxRows(250), 500)
})
