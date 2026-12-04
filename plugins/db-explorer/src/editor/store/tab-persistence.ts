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
    const tab = item as Record<string, unknown>
    if (typeof tab.title !== 'string') return false
    if (tab.kind === 'connection') return tab.connId === null || typeof tab.connId === 'string' && connectionIds.has(tab.connId)
    if (typeof tab.connId !== 'string' || !connectionIds.has(tab.connId)) return false
    if (tab.kind === 'console') return typeof tab.consoleId === 'string' && /^k-[a-f0-9]{8}$/.test(tab.consoleId)
    if (tab.kind === 'nosql-console') return typeof tab.consoleId === 'string' && /^n-[a-f0-9]{8}$/.test(tab.consoleId)
    if (tab.kind === 'table') return typeof tab.schema === 'string' && typeof tab.table === 'string'
    if (tab.kind === 'redis-key') return Number.isInteger(tab.databaseIndex) && Number(tab.databaseIndex) >= 0 && Number(tab.databaseIndex) <= 15 && typeof tab.key === 'string'
    if (tab.kind === 'mongo-collection') return typeof tab.database === 'string' && typeof tab.collection === 'string'
    if (tab.kind === 'ddl') return typeof tab.schema === 'string' && typeof tab.name === 'string' &&
      (tab.objectKind === 'table' || tab.objectKind === 'view' || tab.objectKind === 'matview')
    return false
  })
}
