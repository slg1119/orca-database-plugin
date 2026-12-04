import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ConnectionConfig } from '../../../../src/shared/model.ts'
import type { TabState } from '../../../../src/editor/store/tabs.ts'
import { buildPaletteIndex, filterPaletteIndex, ACTIVITY_REGISTRY, isInspectorOpen, mergeQueryHistory, statusBarContent, toggleInspector } from '../../../../src/editor/shell/logic.ts'
import { buildTree, type TreeState } from '../../../../src/editor/explorer/tree-model.ts'
import type { QueryHistoryEntry } from '../../../../src/editor/console/logic.ts'

const connection: ConnectionConfig = { id: 'db-1', name: 'Shop', driver: 'postgres', host: 'localhost', port: 5432 }
const consoleTab: TabState = { kind: 'console', id: 'console:db-1:k-12345678', connId: 'db-1', consoleId: 'k-12345678', title: 'Console: Shop' }

test('command palette index contains open tabs and only already-loaded table and view nodes', () => {
  const roots = buildTree([{ id: connection.id, conn: connection }])
  const table = { id: 'table:orders', label: 'orders', kind: 'object' as const, connId: connection.id, schema: 'public', name: 'orders', objectKind: 'table' as const }
  const view = { id: 'view:revenue', label: 'revenue', kind: 'object' as const, connId: connection.id, schema: 'public', name: 'revenue', objectKind: 'view' as const }
  const state: TreeState = { [connection.id]: { status: 'loaded', children: [{ id: 'schema:public', label: 'public', kind: 'schema', children: [table, view] }] } }
  const recent: QueryHistoryEntry[] = [{ sql: 'select * from orders', at: '2026-12-04T10:00:00.000Z', elapsedMs: 25, ok: true }]
  const index = buildPaletteIndex([consoleTab], [connection], roots, state, { [connection.id]: recent })

  assert.ok(index.some(item => item.kind === 'tab' && item.tabId === consoleTab.id))
  assert.ok(index.some(item => item.kind === 'connection' && item.connId === connection.id))
  assert.ok(index.some(item => item.kind === 'query' && item.sql === recent[0]?.sql))
  assert.ok(index.some(item => item.kind === 'table' && item.name === 'orders'))
  assert.ok(index.some(item => item.kind === 'view' && item.name === 'revenue'))
  assert.equal(filterPaletteIndex(index, 'rev')[0]?.name, 'revenue')
  assert.ok(filterPaletteIndex(index, 'rev').some(item => item.name === 'revenue'))
  assert.equal(filterPaletteIndex(index, 'shop')[0]?.kind, 'connection')
  assert.equal(filterPaletteIndex(index, 'select orders')[0]?.kind, 'query')
  assert.equal(filterPaletteIndex(index, 'new con')[0]?.label, 'New console')
})

test('history merges live updates with older storage in newest-first order', () => {
  const older: QueryHistoryEntry = { sql: 'select 1', at: '2026-12-04T09:00:00.000Z', elapsedMs: 2, ok: true }
  const latest: QueryHistoryEntry = { sql: 'select 2', at: '2026-12-04T10:00:00.000Z', elapsedMs: 3, ok: true }
  assert.deepEqual(mergeQueryHistory([older], [latest, older]), [latest, older])
})

test('activity registry exposes only database explorer and query history', () => {
  assert.deepEqual(ACTIVITY_REGISTRY.map(item => item.id), ['database', 'history'])
  assert.ok(ACTIVITY_REGISTRY.every(item => item.label && item.icon))
})

test('inspector visibility toggles independently for each tab and defaults open', () => {
  const original = { 'document-a:table:orders': true, 'document-a:console': false }
  assert.equal(isInspectorOpen(original, 'document-a:table:orders'), true)
  assert.equal(isInspectorOpen(original, 'document-a:console'), false)
  assert.equal(isInspectorOpen(original, 'new-tab'), true)

  const next = toggleInspector(original, 'document-a:table:orders')
  assert.equal(next['document-a:table:orders'], false)
  assert.equal(next['document-a:console'], false)
  assert.equal(original['document-a:table:orders'], true)
  assert.deepEqual(toggleInspector(next, null), next)
})

test('status bar formats connection, schema, transaction, cursor and last result', () => {
  assert.deepEqual(statusBarContent({
    connectionName: 'Shop', driver: 'postgres', schema: 'public', transactionMode: 'Tx: Auto',
    line: 6, column: 26, rowCount: 500, elapsedMs: 32,
  }), {
    connection: 'Shop · PostgreSQL', schema: 'public', transaction: 'Tx: Auto',
    cursor: 'Ln 6, Col 26', result: '500 rows · 32 ms',
  })
  assert.deepEqual(statusBarContent({ connectionName: 'Shop', driver: 'mysql', serverVersion: '8.4', transactionMode: 'Read only' }), {
    connection: 'Shop · MySQL · 8.4', schema: '—', transaction: 'Read only', cursor: null, result: null,
  })
  assert.deepEqual(statusBarContent({ connectionName: 'Shop', driver: 'postgres' }), {
    connection: 'Shop · PostgreSQL', schema: '—', transaction: 'Tx: Auto', cursor: null, result: null,
  })
})
