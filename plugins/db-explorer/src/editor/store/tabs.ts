import { signal, type Signal } from '@preact/signals'
import { request } from '../rpc.ts'
import type { ObjectKind } from '../../shared/model.ts'
import { doc } from './doc.ts'
import { restoredTabs, tabStorageKey } from './tab-persistence.ts'

export type TabState =
  | { kind: 'console'; id: string; connId: string; consoleId: string; title: string }
  | { kind: 'nosql-console'; id: string; connId: string; consoleId: string; title: string }
  | { kind: 'table'; id: string; connId: string; schema: string; table: string; title: string }
  | { kind: 'redis-key'; id: string; connId: string; databaseIndex: number; key: string; title: string }
  | { kind: 'mongo-collection'; id: string; connId: string; database: string; collection: string; title: string }
  | { kind: 'ddl'; id: string; connId: string; schema: string; name: string; objectKind: ObjectKind; title: string }
  | { kind: 'connection'; id: string; connId: string | null; title: string }

export const tabs: Signal<TabState[]> = signal([])
export const activeTabId: Signal<string | null> = signal(null)

function currentStorageKey(): string {
  return tabStorageKey(doc.value.connections.map(conn => conn.id))
}

function persist(): void {
  if (typeof orca === 'undefined' || !orca.storage) return
  void orca.storage.set(currentStorageKey(), tabs.value as unknown as import('orca/host').JsonValue).catch(() => {})
}

export async function restoreTabs(): Promise<void> {
  if (typeof orca === 'undefined' || !orca.storage) return
  try {
    const stored = await orca.storage.get(currentStorageKey())
    const values = restoredTabs(stored, new Set(doc.value.connections.map(conn => conn.id)))
    tabs.value = values
    activeTabId.value = values[0]?.id ?? null
  } catch {
    tabs.value = []
    activeTabId.value = null
  }
}

export function openTab(tab: TabState): void {
  const existing = tabs.value.find(item => item.id === tab.id)
  tabs.value = existing ? tabs.value : [...tabs.value, tab]
  activeTabId.value = existing?.id ?? tab.id
  persist()
}

export function closeTab(id: string): void {
  const closing = tabs.value.find(tab => tab.id === id)
  tabs.value = tabs.value.filter(tab => tab.id !== id)
  if (activeTabId.value === id) activeTabId.value = tabs.value.at(-1)?.id ?? null
  if (closing?.kind === 'console') void request('console.close', { consoleId: closing.consoleId }).catch(() => {})
  persist()
}

export function newConsole(connId: string): Extract<TabState, { kind: 'console' }> {
  const bytes = crypto.getRandomValues(new Uint8Array(4))
  const consoleId = 'k-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  const conn = doc.value.connections.find(item => item.id === connId)
  const tab: Extract<TabState, { kind: 'console' }> = { kind: 'console', id: `console:${connId}:${consoleId}`, connId, consoleId, title: `Console: ${conn?.name ?? connId}` }
  openTab(tab)
  return tab
}

export function newNoSqlConsole(connId: string): Extract<TabState, { kind: 'nosql-console' }> {
  const bytes = crypto.getRandomValues(new Uint8Array(4))
  const consoleId = 'n-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  const conn = doc.value.connections.find(item => item.id === connId)
  const tab: Extract<TabState, { kind: 'nosql-console' }> = { kind: 'nosql-console', id: `nosql-console:${connId}:${consoleId}`, connId, consoleId, title: `${conn?.driver === 'redis' ? 'Redis' : 'MongoDB'} console` }
  openTab(tab)
  return tab
}
