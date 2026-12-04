import type { ConnectionConfig, DriverId } from '../../shared/model.ts'
import { LIMITS } from '../../shared/protocol.ts'
import type { QueryHistoryEntry } from '../console/logic.ts'
import type { TabState } from '../store/tabs.ts'
import type { TreeNode, TreeState } from '../explorer/tree-model.ts'

export type ActivityId = 'database' | 'history'
export type ActivityItem = { id: ActivityId; label: string; icon: 'database' | 'history' }

/** Keep this list to implemented views; future activities can be registered here. */
export const ACTIVITY_REGISTRY: readonly ActivityItem[] = [
  { id: 'database', label: 'Database explorer', icon: 'database' },
  { id: 'history', label: 'Query history', icon: 'history' },
]

export type PaletteItem = {
  id: string
  kind: 'tab' | 'connection' | 'query' | 'table' | 'view' | 'command'
  label: string
  detail: string
  tabId?: string
  connId?: string
  sql?: string
  schema?: string
  name?: string
  objectKind?: 'table' | 'view' | 'matview'
  database?: string
  collection?: string
  databaseIndex?: number
  key?: string
  command?: 'new-console' | 'add-connection' | 'refresh' | 'toggle-inspector' | 'run' | 'close-tab'
}

export function buildPaletteIndex(
  tabs: readonly TabState[],
  connections: readonly ConnectionConfig[],
  roots: readonly TreeNode[],
  treeState: TreeState,
  historyByConnection: Readonly<Record<string, readonly QueryHistoryEntry[]>> = {},
): PaletteItem[] {
  const items: PaletteItem[] = tabs.map(tab => ({
    id: `tab:${tab.id}`, kind: 'tab', label: tab.title,
    detail: `${tab.kind} · ${connections.find(conn => conn.id === tab.connId)?.name ?? ''}`,
    tabId: tab.id,
  }))

  for (const conn of connections) {
    items.push({
      id: `connection:${conn.id}`,
      kind: 'connection',
      label: conn.name,
      detail: `${driverLabels[conn.driver]} · Open console`,
      connId: conn.id,
    })
    for (const [index, entry] of (historyByConnection[conn.id] ?? []).entries()) {
      items.push({
        id: `query:${conn.id}:${entry.at}:${index}`,
        kind: 'query',
        label: entry.sql.replace(/\s+/g, ' ').trim().slice(0, 100) || '(empty query)',
        detail: `${conn.name} · Recent query`,
        connId: conn.id,
        sql: entry.sql,
      })
    }
  }

  const visit = (nodes: readonly TreeNode[]) => {
    for (const node of nodes) {
      if (node.kind === 'object' && node.connId && node.schema && node.name && node.objectKind) {
        const kind = node.objectKind === 'table' ? 'table' : 'view'
        items.push({
          id: `object:${node.id}`, kind, label: node.name,
          detail: `${connections.find(conn => conn.id === node.connId)?.name ?? ''} · ${node.schema} · ${node.objectKind}`,
          connId: node.connId, schema: node.schema, name: node.name, objectKind: node.objectKind,
        })
      }
      if (node.kind === 'redis-key' && node.connId && node.key && node.databaseIndex !== undefined) {
        items.push({ id: `key:${node.id}`, kind: 'table', label: node.key, detail: `${connections.find(conn => conn.id === node.connId)?.name ?? ''} · Redis DB ${node.databaseIndex}`, connId: node.connId, key: node.key, databaseIndex: node.databaseIndex })
      }
      if (node.kind === 'mongo-collection' && node.connId && node.database && node.mongoCollection) {
        items.push({ id: `collection:${node.id}`, kind: 'table', label: node.mongoCollection, detail: `${connections.find(conn => conn.id === node.connId)?.name ?? ''} · ${node.database}`, connId: node.connId, database: node.database, collection: node.mongoCollection })
      }
      visit(treeState[node.id]?.children ?? node.children ?? [])
    }
  }
  visit(roots)

  const commands: Array<[PaletteItem['command'], string, string]> = [
    ['new-console', 'New console', 'Create a database console'],
    ['add-connection', 'Add connection', 'Create a database connection'],
    ['refresh', 'Refresh', 'Reload the database explorer'],
    ['toggle-inspector', 'Toggle inspector', 'Show or hide the inspector'],
    ['run', 'Run', 'Run the active console statement'],
    ['close-tab', 'Close tab', 'Close the active editor tab'],
  ]
  items.push(...commands.map(([command, label, detail]) => ({
    id: `command:${command}`, kind: 'command' as const, label, detail, command,
  })))
  return items
}

/** Merge storage reads with live console updates without letting an older read erase a new query. */
export function mergeQueryHistory<T extends QueryHistoryEntry>(
  ...lists: readonly (readonly T[])[]
): T[] {
  const merged = new Map<string, T>()
  for (const list of lists) {
    for (const entry of list) {
      const key = `${entry.at}\u0000${entry.sql}`
      const previous = merged.get(key)
      if (!previous || entry.elapsedMs > previous.elapsedMs) merged.set(key, entry)
    }
  }
  return [...merged.values()]
    .sort((left, right) => Date.parse(right.at) - Date.parse(left.at))
    .slice(0, LIMITS.historyEntries)
}

function subsequenceScore(query: string, target: string): number | null {
  let cursor = 0
  let score = 0
  let previous = -2
  for (const char of query) {
    const found = target.indexOf(char, cursor)
    if (found < 0) return null
    score += found === previous + 1 ? 8 : Math.max(1, 6 - (found - cursor))
    if (found === 0 || /[\s._:/-]/.test(target[found - 1] ?? '')) score += 5
    previous = found
    cursor = found + 1
  }
  return score - Math.max(0, target.length - query.length) * 0.02
}

export function filterPaletteIndex<T extends Pick<PaletteItem, 'label' | 'detail'>>(
  items: readonly T[], query: string,
): T[] {
  const tokens = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean)
  if (!tokens.length) return [...items]
  return items.map((item, index) => {
    const label = item.label.toLocaleLowerCase()
    const detail = item.detail.toLocaleLowerCase()
    let total = 0
    for (const token of tokens) {
      const labelScore = subsequenceScore(token, label)
      const detailScore = subsequenceScore(token, detail)
      if (labelScore === null && detailScore === null) return null
      total += Math.max(labelScore ?? -Infinity, detailScore === null ? -Infinity : detailScore - 5)
    }
    return { item, index, score: total }
  }).filter((result): result is { item: T; index: number; score: number } => result !== null)
    .sort((left, right) => right.score - left.score || left.index - right.index)
    .map(result => result.item)
}

export type InspectorState = Readonly<Record<string, boolean>>

export function isInspectorOpen(state: InspectorState, tabId: string | null): boolean {
  return tabId ? state[tabId] ?? true : false
}

export function toggleInspector(state: InspectorState, tabId: string | null): Record<string, boolean> {
  if (!tabId) return { ...state }
  return { ...state, [tabId]: !isInspectorOpen(state, tabId) }
}

export type StatusBarInput = {
  connectionName?: string | null
  driver?: DriverId | null
  serverVersion?: string | null
  schema?: string | null
  transactionMode?: string | null
  line?: number | null
  column?: number | null
  rowCount?: number | null
  elapsedMs?: number | null
}

export type StatusBarContent = {
  connection: string | null
  schema: string | null
  transaction: string
  cursor: string | null
  result: string | null
}

const driverLabels: Record<DriverId, string> = { postgres: 'PostgreSQL', mysql: 'MySQL', oracle: 'Oracle', sqlite: 'SQLite', sqlserver: 'SQL Server', clickhouse: 'ClickHouse', redis: 'Redis', mongodb: 'MongoDB' }

export function statusBarContent(input: StatusBarInput): StatusBarContent {
  const connection = input.connectionName
    ? [input.connectionName, input.driver ? driverLabels[input.driver] : null, input.serverVersion].filter(Boolean).join(' · ')
    : null
  const resultParts: string[] = []
  if (input.rowCount !== null && input.rowCount !== undefined) resultParts.push(`${input.rowCount.toLocaleString()} rows`)
  if (input.elapsedMs !== null && input.elapsedMs !== undefined && input.elapsedMs >= 0) resultParts.push(`${input.elapsedMs} ms`)
  return {
    connection,
    schema: input.schema || '—',
    transaction: input.transactionMode || 'Tx: Auto',
    cursor: input.line && input.column ? `Ln ${input.line}, Col ${input.column}` : null,
    result: resultParts.length ? resultParts.join(' · ') : null,
  }
}
