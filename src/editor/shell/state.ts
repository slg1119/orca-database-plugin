import { signal } from '@preact/signals'
import type { Cell, Column, ConnectionConfig, SchemaInfo } from '../../shared/model.ts'
import type { QueryHistoryEntry } from '../console/logic.ts'
import type { TreeNode, TreeState } from '../explorer/tree-model.ts'
import { mergeQueryHistory, type ActivityId } from './logic.ts'
import { activeTabId, newConsole, newNoSqlConsole, tabs, type TabState } from '../store/tabs.ts'
import { doc } from '../store/doc.ts'

export type ActiveConsoleTools = {
  conn: ConnectionConfig
  consoleId: string
  schema: string | null
  schemas: SchemaInfo[]
  isRunning: boolean
  maxRows: number
  historyEntries: QueryHistoryEntry[]
  run(): void
  runScript(): void
  cancel(): boolean
  chooseSchema(schema: string): void
  setMaxRows(value: number): void
  insertSql(sql: string, replace?: boolean): void
}

export type GridInspectorSelection = {
  tabId: string
  rowIndex: number | null
  columnIndex: number | null
  columns: Column[]
  row?: Cell[]
  documentJson?: string | null
}

export const activeConsoleTools = signal<ActiveConsoleTools | null>(null)
export const activeActivity = signal<ActivityId>('database')
export const sidebarExpanded = signal(true)
export const explorerSnapshot = signal<{ roots: TreeNode[]; state: TreeState }>({ roots: [], state: {} })
export const gridInspectorSelection = signal<GridInspectorSelection | null>(null)
export const activeCursor = signal<{ tabId: string; line: number; column: number } | null>(null)
export const activeResultStatus = signal<{ tabId: string; rowCount: number | null; elapsedMs: number | null }>({ tabId: '', rowCount: null, elapsedMs: null })
export const historyInsertRequest = signal<{ consoleId: string; sql: string; nonce: number } | null>(null)
export const noSqlHistoryInsertRequest = signal<{ consoleId: string; statement: string; nonce: number } | null>(null)
export const queryHistoryByConnection = signal<Record<string, QueryHistoryEntry[]>>({})
export const inspectorOpenByTab = signal<Record<string, boolean>>({})

export function setGridInspectorSelection(value: GridInspectorSelection | null): void {
  gridInspectorSelection.value = value
}

export function mergeConnectionHistory(connId: string, entries: readonly QueryHistoryEntry[]): QueryHistoryEntry[] {
  const current = queryHistoryByConnection.value[connId] ?? []
  const merged = mergeQueryHistory(current, entries)
  queryHistoryByConnection.value = { ...queryHistoryByConnection.value, [connId]: merged }
  return merged
}

export function selectConsoleForConnection(connId: string): Extract<TabState, { kind: 'console' }> {
  const activeConsoleId = activeConsoleTools.value?.conn.id === connId ? activeConsoleTools.value.consoleId : null
  let consoleTab = activeConsoleId
    ? tabs.value.find((tab): tab is Extract<TabState, { kind: 'console' }> => tab.kind === 'console' && tab.consoleId === activeConsoleId)
    : undefined
  consoleTab ??= tabs.value.find((tab): tab is Extract<TabState, { kind: 'console' }> => tab.kind === 'console' && tab.connId === connId)
  if (!consoleTab) consoleTab = newConsole(connId)
  activeTabId.value = consoleTab.id
  return consoleTab
}

export function openHistoryQuery(connId: string, sql: string): void {
  const conn = doc.value.connections.find(item => item.id === connId)
  if (conn?.driver === 'redis' || conn?.driver === 'mongodb') {
    const existing = tabs.value.find((tab): tab is Extract<TabState, { kind: 'nosql-console' }> => tab.kind === 'nosql-console' && tab.connId === connId)
    const tab = existing ?? newNoSqlConsole(connId)
    activeTabId.value = tab.id
    noSqlHistoryInsertRequest.value = { consoleId: tab.consoleId, statement: sql, nonce: Date.now() }
    activeActivity.value = 'database'
    sidebarExpanded.value = true
    return
  }
  const consoleTab = selectConsoleForConnection(connId)
  historyInsertRequest.value = { consoleId: consoleTab.consoleId, sql, nonce: Date.now() }
  activeActivity.value = 'database'
  sidebarExpanded.value = true
}

export function setInspectorOpen(tabId: string, open: boolean): void {
  inspectorOpenByTab.value = { ...inspectorOpenByTab.value, [tabId]: open }
  void orca.storage.set(`ui:inspector:${tabId}`, open).catch(() => {})
}
