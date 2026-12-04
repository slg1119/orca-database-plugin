import type { ConnectionConfig, DriverId } from '../../shared/model.ts'

export type TreeNode = {
  id: string
  label: string
  kind: 'connection' | 'schema' | 'group' | 'object' | 'detail' | 'redis-database' | 'redis-folder' | 'redis-key' | 'mongo-database' | 'mongo-collection' | 'mongo-indexes' | 'mongo-index' | 'load-more'
  connId?: string
  schema?: string
  name?: string
  objectKind?: 'table' | 'view' | 'matview'
  collection?: 'tables' | 'views' | 'matviews' | 'columns' | 'indexes' | 'foreignKeys'
  detailKind?: 'column' | 'index' | 'foreign-key'
  databaseIndex?: number
  database?: string
  key?: string
  keyType?: string
  ttl?: number
  cursor?: string
  keyPattern?: string
  parentDatabaseNodeId?: string
  mongoCollection?: string
  collectionKind?: 'collection' | 'view'
  columnType?: string
  isPrimaryKey?: boolean
  isForeignKey?: boolean
  expanded?: boolean
  children?: TreeNode[]
}

export type ConnectionRoot = { id: string; conn: ConnectionConfig }
export type NodeLoadState = { expanded?: boolean; status?: 'idle' | 'loading' | 'loaded' | 'error'; error?: string; children?: TreeNode[] }
export type TreeState = Record<string, NodeLoadState>
export type TreeAction =
  | { type: 'toggle'; id: string }
  | { type: 'loading'; id: string }
  | { type: 'loaded'; id: string; children: TreeNode[] }
  | { type: 'failed'; id: string; error: string }
  | { type: 'refresh'; id: string }

export function childTreeLevel(parentLevel: number): number {
  return parentLevel + 1
}

export function treeIndentPx(level: number): number {
  return 6 + (level - 1) * 14
}

export function supportsMaterializedViews(driver: DriverId): boolean {
  return driver === 'postgres' || driver === 'oracle' || driver === 'clickhouse'
}

export function buildTree(connections: readonly ConnectionRoot[]): TreeNode[] {
  return connections.map(({ id, conn }) => ({
    id,
    label: conn.name,
    kind: 'connection',
    connId: conn.id
  }))
}

export function reduceTree(state: TreeState, action: TreeAction): TreeState {
  const current = state[action.id] ?? { status: 'idle' as const }
  if (action.type === 'toggle') return { ...state, [action.id]: { ...current, expanded: !current.expanded } }
  if (action.type === 'loading') return { ...state, [action.id]: { ...current, status: 'loading', error: undefined } }
  if (action.type === 'loaded') return { ...state, [action.id]: { ...current, status: 'loaded', error: undefined, children: action.children } }
  if (action.type === 'failed') return { ...state, [action.id]: { ...current, status: 'error', error: action.error } }
  return { ...state, [action.id]: { ...current, status: 'idle', error: undefined } }
}

export function visibleTree(nodes: readonly TreeNode[], state: TreeState, filter = ''): TreeNode[] {
  const needle = filter.trim().toLocaleLowerCase()
  const output: TreeNode[] = []
  const visit = (node: TreeNode) => {
    const current = state[node.id]
    const children = current?.children ?? node.children ?? []
    const visibleChildren = children.filter(child => !needle || child.label.toLocaleLowerCase().includes(needle))
    if (!needle || node.label.toLocaleLowerCase().includes(needle) || visibleChildren.length > 0) output.push(node)
    if (current?.expanded) for (const child of visibleChildren) visit(child)
  }
  nodes.forEach(visit)
  return output
}
