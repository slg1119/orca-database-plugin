import type { TabState } from './tabs.ts'

/** FNV-1a over sorted ids keeps a workspace's tab list stable across connection order changes. */
export function tabStorageKey(connIds: readonly string[]): string {
  const source = [...new Set(connIds)].sort().join('\u0000')
  let hash = 0x811c9dc5
  for (let index = 0; index < source.length; index += 1) {
    hash ^= source.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return `tabs:${(hash >>> 0).toString(16).padStart(8, '0')}`
}

export function restoredTabs(value: unknown, connectionIds: ReadonlySet<string>): TabState[] {
  if (!Array.isArray(value)) return []
  return value.filter((item): item is TabState => {
    if (typeof item !== 'object' || item === null || typeof (item as { id?: unknown }).id !== 'string') return false
    const tab = item as Partial<TabState> & { connId?: unknown }
    if (tab.kind === 'connection') return tab.connId === null || connectionIds.has(String(tab.connId))
    return typeof tab.connId === 'string' && connectionIds.has(tab.connId) &&
      ['console', 'table', 'ddl'].includes(tab.kind ?? '') && typeof tab.title === 'string'
  })
}
