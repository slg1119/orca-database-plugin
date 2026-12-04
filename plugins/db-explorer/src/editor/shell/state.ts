import { signal } from '@preact/signals'
import type { Cell, Column, ConnectionConfig, SchemaInfo } from '../../shared/model.ts'
import type { QueryHistoryEntry } from '../console/logic.ts'
import type { TreeNode, TreeState } from '../explorer/tree-model.ts'
import type { ActivityId } from './logic.ts'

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
}

export const activeConsoleTools = signal<ActiveConsoleTools | null>(null)
export const activeActivity = signal<ActivityId>('database')
export const sidebarExpanded = signal(true)
export const explorerSnapshot = signal<{ roots: TreeNode[]; state: TreeState }>({ roots: [], state: {} })
export const gridInspectorSelection = signal<GridInspectorSelection | null>(null)
export const activeCursor = signal<{ tabId: string; line: number; column: number } | null>(null)
export const activeResultStatus = signal<{ tabId: string; rowCount: number | null; elapsedMs: number | null }>({ tabId: '', rowCount: null, elapsedMs: null })
export const historyInsertRequest = signal<{ consoleId: string; sql: string; nonce: number } | null>(null)
export const inspectorOpenByTab = signal<Record<string, boolean>>({})

export function setGridInspectorSelection(value: GridInspectorSelection | null): void {
  gridInspectorSelection.value = value
}

export function setInspectorOpen(tabId: string, open: boolean): void {
  inspectorOpenByTab.value = { ...inspectorOpenByTab.value, [tabId]: open }
  void orca.storage.set(`ui:inspector:${tabId}`, open).catch(() => {})
}
