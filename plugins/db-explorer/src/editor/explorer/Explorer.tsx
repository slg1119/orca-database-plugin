import { useEffect, useMemo, useState } from 'preact/hooks'
import type { ConnectionConfig, ObjectKind, SchemaInfo } from '../../shared/model.ts'
import { doc, readOnlyDoc, updateDoc } from '../store/doc.ts'
import { unsupportedConnections } from '../../shared/orcadb.ts'
import { newConsole, newNoSqlConsole, openTab, type TabState } from '../store/tabs.ts'
import type { EditorServices } from '../services.ts'
import { activeActivity, explorerSnapshot, openHistoryQuery, queryHistoryByConnection, sidebarExpanded } from '../shell/state.ts'
import { buildTree, childTreeLevel, reduceTree, supportsMaterializedViews, treeIndentPx, type NodeLoadState, type TreeAction, type TreeNode, type TreeState } from './tree-model.ts'
import { groupRedisKeys } from '../../shared/nosql/redis.ts'

type Props = { services: EditorServices; onAddConnection(): void }
type MenuState = { x: number; y: number; node: TreeNode } | null
type ConnState = { state: string; message?: string }

function objectNode(connId: string, schema: string, kind: ObjectKind, name: string): TreeNode {
  return { id: `object:${connId}:${schema}:${kind}:${name}`, label: name, kind: 'object', connId, schema, name, objectKind: kind }
}

function filterNodes(nodes: TreeNode[], state: TreeState, filter: string): TreeNode[] {
  const needle = filter.trim().toLocaleLowerCase()
  if (!needle) return nodes
  return nodes.flatMap(node => {
    const children = state[node.id]?.children ?? node.children ?? []
    const filtered = filterNodes(children, state, filter)
    return node.label.toLocaleLowerCase().includes(needle) || filtered.length ? [{ ...node, children: filtered, expanded: filtered.length > 0 }] : []
  })
}

function nodeCanExpand(node: TreeNode): boolean {
  return !['detail', 'redis-key', 'mongo-index'].includes(node.kind) && !(node.kind === 'mongo-collection' && node.collectionKind === 'view')
}

function redisNodes(connId: string, databaseNodeId: string, databaseIndex: number, pattern: string, keys: { key: string; type: string; ttl: number }[], cursor: string | null): TreeNode[] {
  const convert = (node: ReturnType<typeof groupRedisKeys>[number]): TreeNode => {
    if (node.kind === 'key') return {
      id: `redis-key:${connId}:${databaseIndex}:${node.key}`, label: node.name,
      kind: 'redis-key', connId, databaseIndex, key: node.key, keyType: node.type, ttl: node.ttl
    }
    return { id: `redis-folder:${connId}:${databaseIndex}:${node.path}`, label: node.name, kind: 'redis-folder', connId, databaseIndex, children: node.children.map(convert) }
  }
  const children = groupRedisKeys(keys).map(convert)
  if (cursor) children.push({
    id: `redis-more:${connId}:${databaseIndex}:${cursor}`, label: 'Load more…', kind: 'load-more', connId,
    databaseIndex, cursor, keyPattern: pattern, parentDatabaseNodeId: databaseNodeId
  })
  return children
}

function mergeRedisNodes(previous: TreeNode[], incoming: TreeNode[]): TreeNode[] {
  const merged = new Map(previous.filter(node => node.kind !== 'load-more').map(node => [node.id, node]))
  for (const node of incoming) {
    const existing = merged.get(node.id)
    merged.set(node.id, existing?.kind === 'redis-folder' && node.kind === 'redis-folder'
      ? { ...node, children: mergeRedisNodes(existing.children ?? [], node.children ?? []) }
      : node)
  }
  return [...merged.values()]
}

export function Explorer({ services, onAddConnection }: Props) {
  const connections = doc.value.connections
  const roots = useMemo(() => buildTree(connections.map(conn => ({ id: conn.id, conn }))), [connections])
  const [state, setState] = useState<TreeState>({})
  const [filter, setFilter] = useState('')
  const [redisKeyPattern, setRedisKeyPattern] = useState('*')
  const [menu, setMenu] = useState<MenuState>(null)
  const [width, setWidth] = useState(260)
  const [connStates, setConnStates] = useState<Record<string, ConnState>>({})
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [recentOpen, setRecentOpen] = useState(true)
  const histories = queryHistoryByConnection.value
  const recentQueries = useMemo(() => connections
    .flatMap(conn => (histories[conn.id] ?? []).map(entry => ({ conn, ...entry })))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
    .slice(0, 3), [connections, histories])

  useEffect(() => { explorerSnapshot.value = { roots, state } }, [roots, state])

  useEffect(() => {
    const refresh = () => setState({})
    window.addEventListener('dbx:refresh-explorer', refresh)
    return () => window.removeEventListener('dbx:refresh-explorer', refresh)
  }, [])

  useEffect(() => {
    let alive = true
    void orca.storage.get('ui:explorerWidth').then(value => {
      if (alive && typeof value === 'number' && value >= 180 && value <= 520) setWidth(value)
    }).catch(() => {})
    return () => { alive = false }
  }, [])

  useEffect(() => services.onEvent('conn.state', event => {
    setConnStates(current => ({ ...current, [event.connId]: { state: event.state, message: event.message } }))
  }), [services])

  function act(action: TreeAction) { setState(current => reduceTree(current, action)) }

  async function load(node: TreeNode): Promise<void> {
    const conn = node.connId ? connections.find(item => item.id === node.connId) : undefined
    if (!conn) return
    act({ type: 'loading', id: node.id })
    try {
      let children: TreeNode[]
      let preloaded: { group: TreeNode; children: TreeNode[] }[] = []
      if (node.kind === 'connection') {
        if (conn.driver === 'redis') {
          const result = await services.withPassword(conn, () => services.request('redis.databases', { conn }))
          children = result.databases.map(database => ({ id: `redis-db:${conn.id}:${database.index}`, label: `DB ${database.index} · ${database.keys} keys`, kind: 'redis-database', connId: conn.id, databaseIndex: database.index }))
        } else if (conn.driver === 'mongodb') {
          const result = await services.withPassword(conn, () => services.request('mongo.databases', { conn }))
          children = result.databases.map(database => ({ id: `mongo-db:${conn.id}:${database}`, label: database, kind: 'mongo-database', connId: conn.id, database }))
        } else {
          const result = await services.withPassword(conn, () => services.request('meta.schemas', { conn }))
          children = filterSchemas(conn, result.schemas).map(schema => ({
            id: `schema:${conn.id}:${schema.name}`, label: schema.name, kind: 'schema', connId: conn.id, schema: schema.name
          }))
        }
      } else if (node.kind === 'redis-database' && node.databaseIndex !== undefined) {
        const result = await services.withPassword(conn, () => services.request('redis.keys', { conn, databaseIndex: node.databaseIndex!, pattern: redisKeyPattern, count: 200 }))
        children = redisNodes(conn.id, node.id, node.databaseIndex, redisKeyPattern, result.keys, result.nextCursor)
      } else if (node.kind === 'load-more' && node.databaseIndex !== undefined && node.cursor && node.parentDatabaseNodeId) {
        const result = await services.withPassword(conn, () => services.request('redis.keys', { conn, databaseIndex: node.databaseIndex!, pattern: node.keyPattern ?? redisKeyPattern, cursor: node.cursor, count: 200 }))
        const parent = node.parentDatabaseNodeId
        const previous = state[parent]?.children ?? []
        children = mergeRedisNodes(previous, redisNodes(conn.id, parent, node.databaseIndex, node.keyPattern ?? redisKeyPattern, result.keys, result.nextCursor))
        act({ type: 'loaded', id: parent, children })
        return
      } else if (node.kind === 'mongo-database' && node.database) {
        const result = await services.withPassword(conn, () => services.request('mongo.collections', { conn, database: node.database! }))
        children = result.collections.map(item => ({
          id: `mongo-collection:${conn.id}:${node.database}:${item.name}`,
          label: `${item.name}${item.count === null ? ' · view' : ` · ${item.count} docs`}`,
          kind: 'mongo-collection', connId: conn.id, database: node.database, mongoCollection: item.name, collectionKind: item.kind
        }))
      } else if (node.kind === 'mongo-collection' && node.database && node.mongoCollection) {
        if (node.collectionKind === 'view') children = []
        else {
          const result = await services.withPassword(conn, () => services.request('mongo.indexes', { conn, database: node.database!, collection: node.mongoCollection! }))
          const group: TreeNode = { id: `${node.id}:indexes`, label: `Indexes (${result.indexes.length})`, kind: 'mongo-indexes', connId: conn.id, database: node.database, mongoCollection: node.mongoCollection }
          children = [group]
          preloaded = [{ group, children: result.indexes.map((index, i) => ({
            id: `${node.id}:index:${String(index.name ?? i)}`, label: `${String(index.name ?? `index ${i + 1}`)} · ${JSON.stringify(index.key ?? {})}`,
            kind: 'mongo-index', connId: conn.id, database: node.database, mongoCollection: node.mongoCollection
          })) }]
        }
      } else if (node.kind === 'schema' && node.schema) {
        const result = await services.withPassword(conn, () => services.request('meta.objects', { conn, schema: node.schema! }))
        const hasMaterializedViews = supportsMaterializedViews(conn.driver)
        children = [
          { id: `group:${node.id}:tables`, label: 'Tables', kind: 'group', connId: conn.id, schema: node.schema, collection: 'tables' },
          { id: `group:${node.id}:views`, label: 'Views', kind: 'group', connId: conn.id, schema: node.schema, collection: 'views' },
          ...(hasMaterializedViews ? [{ id: `group:${node.id}:matviews`, label: 'Materialized views', kind: 'group' as const, connId: conn.id, schema: node.schema, collection: 'matviews' as const }] : [])
        ]
        preloaded = [
          { group: children[0]!, children: result.tables.map(row => objectNode(conn.id, node.schema!, 'table', row.name)) },
          { group: children[1]!, children: result.views.map(row => objectNode(conn.id, node.schema!, 'view', row.name)) },
          ...(hasMaterializedViews ? [{ group: children[2]!, children: result.matviews.map(row => objectNode(conn.id, node.schema!, 'matview', row.name)) }] : [])
        ]
      } else if (node.kind === 'object' && node.schema && node.name) {
        const result = await services.withPassword(conn, () => services.request('meta.columns', { conn, schema: node.schema!, table: node.name! }))
        children = [
          { id: `${node.id}:columns`, label: 'Columns', kind: 'group', connId: conn.id, schema: node.schema, name: node.name, objectKind: node.objectKind, collection: 'columns' },
          { id: `${node.id}:indexes`, label: 'Indexes', kind: 'group', connId: conn.id, schema: node.schema, name: node.name, objectKind: node.objectKind, collection: 'indexes' },
          { id: `${node.id}:foreign-keys`, label: 'Foreign keys', kind: 'group', connId: conn.id, schema: node.schema, name: node.name, objectKind: node.objectKind, collection: 'foreignKeys' }
        ]
        preloaded = [
          { group: children[0]!, children: result.columns.map(column => ({ id: `${node.id}:column:${column.name}`, label: column.name, kind: 'detail', connId: conn.id, schema: node.schema, name: column.name, detailKind: 'column', columnType: column.type, isPrimaryKey: column.isPrimaryKey, isForeignKey: result.foreignKeys.some(key => key.columns.includes(column.name)) } as TreeNode)) },
          { group: children[1]!, children: result.indexes.map(index => ({ id: `${node.id}:index:${index.name}`, label: `${index.name} (${index.columns.join(', ')})`, kind: 'detail', connId: conn.id, schema: node.schema, name: index.name, detailKind: 'index' } as TreeNode)) },
          { group: children[2]!, children: result.foreignKeys.map(key => ({ id: `${node.id}:fk:${key.name}`, label: `${key.name} → ${key.refSchema}.${key.refTable}`, kind: 'detail', connId: conn.id, schema: node.schema, name: key.name, detailKind: 'foreign-key' } as TreeNode)) }
        ]
      } else if (node.kind === 'group' && node.schema && node.collection) {
        if (node.collection === 'tables' || node.collection === 'views' || node.collection === 'matviews') {
          const result = await services.withPassword(conn, () => services.request('meta.objects', { conn, schema: node.schema! }))
          const kind = node.collection === 'tables' ? 'table' : node.collection === 'views' ? 'view' : 'matview'
          children = result[node.collection].map(row => objectNode(conn.id, node.schema!, kind, row.name))
        } else if (node.name) {
          const result = await services.withPassword(conn, () => services.request('meta.columns', { conn, schema: node.schema!, table: node.name! }))
          children = node.collection === 'columns'
            ? result.columns.map(column => ({ id: `${node.id}:${column.name}`, label: column.name, kind: 'detail', connId: conn.id, schema: node.schema, name: column.name, detailKind: 'column', columnType: column.type, isPrimaryKey: column.isPrimaryKey, isForeignKey: result.foreignKeys.some(key => key.columns.includes(column.name)) } as TreeNode))
            : node.collection === 'indexes'
              ? result.indexes.map(index => ({ id: `${node.id}:${index.name}`, label: `${index.name} (${index.columns.join(', ')})`, kind: 'detail', connId: conn.id, schema: node.schema, name: index.name, detailKind: 'index' } as TreeNode))
              : result.foreignKeys.map(key => ({ id: `${node.id}:${key.name}`, label: `${key.name} → ${key.refSchema}.${key.refTable}`, kind: 'detail', connId: conn.id, schema: node.schema, name: key.name, detailKind: 'foreign-key' } as TreeNode))
        } else children = []
      } else {
        children = node.children ?? []
      }
      act({ type: 'loaded', id: node.id, children })
      if (preloaded.length) {
        setState(current => {
          let next = current
          for (const { group, children: groupChildren } of preloaded) next = reduceTree(next, { type: 'loaded', id: group.id, children: groupChildren })
          return next
        })
      }
    } catch (error) {
      act({ type: 'failed', id: node.id, error: error instanceof Error ? error.message : String(error) })
    }
  }

  function toggle(node: TreeNode) {
    if (!nodeCanExpand(node)) return
    const current = state[node.id] ?? { status: 'idle' as const }
    act({ type: 'toggle', id: node.id })
    if (current.status !== 'loaded' && current.status !== 'loading') void load(node)
  }

  function openObject(node: TreeNode) {
    if (node.kind === 'redis-key' && node.connId && node.key && node.databaseIndex !== undefined) {
      openTab({ kind: 'redis-key', id: `redis-key-tab:${node.connId}:${node.databaseIndex}:${node.key}`, connId: node.connId, databaseIndex: node.databaseIndex, key: node.key, title: node.key })
      return
    }
    if (node.kind === 'mongo-collection' && node.connId && node.database && node.mongoCollection) {
      openTab({ kind: 'mongo-collection', id: `mongo-tab:${node.connId}:${node.database}:${node.mongoCollection}`, connId: node.connId, database: node.database, collection: node.mongoCollection, title: node.mongoCollection })
      return
    }
    if (!node.connId || !node.schema || !node.name || !node.objectKind) return
    if (node.objectKind === 'table') {
      openTab({ kind: 'table', id: `table:${node.connId}:${node.schema}:${node.name}`, connId: node.connId, schema: node.schema, table: node.name, title: node.name })
    } else {
      const tab: TabState = { kind: 'ddl', id: `ddl:${node.connId}:${node.schema}:${node.name}:${node.objectKind}`, connId: node.connId, schema: node.schema, name: node.name, objectKind: node.objectKind, title: `DDL: ${node.name}` }
      openTab(tab)
    }
  }

  async function runMenuAction(action: string, node: TreeNode) {
    setMenu(null)
    const conn = node.connId ? connections.find(item => item.id === node.connId) : undefined
    if (action === 'new-console' && conn) { conn.driver === 'redis' || conn.driver === 'mongodb' ? newNoSqlConsole(conn.id) : newConsole(conn.id); return }
    if (action === 'open' && ['object', 'redis-key', 'mongo-collection'].includes(node.kind)) { openObject(node); return }
    if (action === 'ddl' && node.kind === 'object') {
      openTab({ kind: 'ddl', id: `ddl:${node.connId}:${node.schema}:${node.name}:${node.objectKind}`, connId: node.connId!, schema: node.schema!, name: node.name!, objectKind: node.objectKind!, title: `DDL: ${node.name}` }); return
    }
    if (action === 'copy') {
      const copied = services.copyText(node.key ?? node.mongoCollection ?? node.name ?? node.label)
      services.notify(copied ? 'Name copied' : 'Copy failed', copied ? 'info' : 'error')
      return
    }
    if (action === 'refresh') { act({ type: 'refresh', id: node.id }); await load(node); return }
    if (action === 'edit' && conn) {
      openTab({ kind: 'connection', id: `connection:${conn.id}`, connId: conn.id, title: `Connection: ${conn.name}` }); return
    }
    if (action === 'schema-filter' && conn) {
      openTab({ kind: 'connection', id: `connection:${conn.id}`, connId: conn.id, title: `Schemas: ${conn.name}` }); return
    }
    if (action === 'disconnect' && conn) {
      try { await services.request('conn.disconnect', { connId: conn.id }); services.notify(`${conn.name} disconnected`) }
      catch (error) { services.notify(String(error), 'error') }
      return
    }
    if (action === 'delete' && conn && await services.confirm({ title: 'Delete connection?', message: `Remove ${conn.name} and its local settings?`, confirmLabel: 'Delete', danger: true })) {
      updateDoc(draft => ({ ...draft, connections: draft.connections.filter(item => item.id !== conn.id) }))
      try { await services.request('conn.forget', { connId: conn.id }) }
      catch (error) { services.notify(`Connection removed, but local cleanup failed: ${String(error)}`, 'error') }
    }
  }

  const visibleRoots = filterNodes(roots, state, filter)
  const connectionStatus = (id: string) => connStates[id]?.state ?? 'idle'

  function openRecentQuery(connId: string, sql: string) {
    openHistoryQuery(connId, sql)
  }

  return <aside class="explorer" style={{ width: `${width}px` }} aria-label="Database explorer">
    <div class="explorer-toolbar">
      <span class="explorer-title">DATABASE</span>
      <button type="button" class="icon-button" aria-label="Add connection" title="Add connection" disabled={readOnlyDoc.value} onClick={onAddConnection}>＋</button>
      <button type="button" class="icon-button" aria-label="Refresh all" title="Refresh all" onClick={() => window.dispatchEvent(new Event('dbx:refresh-explorer'))}>⟳</button>
      <input aria-label="Filter connections and objects" placeholder="Filter" value={filter} onInput={event => setFilter(event.currentTarget.value)} />
    </div>
    {connections.some(conn => conn.driver === 'redis') && <div class="redis-key-filter"><input aria-label="Redis key glob pattern" placeholder="Redis key glob · *" value={redisKeyPattern} onInput={event => setRedisKeyPattern(event.currentTarget.value || '*')} /><button type="button" onClick={() => setState({})}>Apply</button></div>}
    {connections.length === 0 ? <div class="explorer-empty"><p>No connections yet.</p><button class="primary" disabled={readOnlyDoc.value} onClick={onAddConnection}>Add connection</button></div> :
      <div class="tree" role="tree" aria-label="Connections" onKeyDown={event => {
        const target = event.target as HTMLElement
        const item = target.closest<HTMLElement>('[role="treeitem"]')
        if (!item) return
        const all = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="treeitem"]')]
        const index = all.indexOf(item)
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault(); all[Math.max(0, Math.min(all.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]?.focus()
        } else if (event.key === 'ArrowRight') {
          event.preventDefault()
          const node = allNodes(visibleRoots, state).find(row => row.id === item.dataset.nodeId)
          if (node) {
            if (item.getAttribute('aria-expanded') !== 'true') toggle(node)
            else item.parentElement?.querySelector<HTMLElement>(':scope > .tree-branch > [role="treeitem"]')?.focus()
          }
        } else if (event.key === 'ArrowLeft') {
          event.preventDefault(); if (item.getAttribute('aria-expanded') === 'true') { const node = allNodes(visibleRoots, state).find(row => row.id === item.dataset.nodeId); if (node) toggle(node) } else item.closest<HTMLElement>(`.tree-branch`)?.parentElement?.closest<HTMLElement>('.tree-branch')?.querySelector<HTMLElement>(':scope > [role="treeitem"]')?.focus()
        } else if (event.key === 'Enter') {
          event.preventDefault(); const node = allNodes(visibleRoots, state).find(row => row.id === item.dataset.nodeId); if (node) node.kind === 'object' ? openObject(node) : toggle(node)
        }
      }}>
        {visibleRoots.map(node => <TreeBranch key={node.id} node={node} state={state} level={1} parentId={null} connState={node.kind === 'connection' ? connectionStatus(node.connId ?? '') : undefined} onToggle={toggle} onOpen={openObject} onContext={(event, node) => { event.preventDefault(); setMenu({ x: event.clientX, y: event.clientY, node }) }} onRetry={load} focusedId={focusedId} setFocusedId={setFocusedId} />)}
      </div>}
    {(() => {
      const unsupported = unsupportedConnections(doc.value)
      if (!unsupported.length) return null
      const names = unsupported.map(item => `${String(item.name)} (${String(item.driver)})`).join(', ')
      return <p class="explorer-notice" role="note">{unsupported.length === 1 ? '1 connection needs' : `${unsupported.length} connections need`} a newer DB Explorer: {names}. It stays in the file unchanged.</p>
    })()}
    <section class="recent-query-section">
      <button type="button" class="recent-query-heading" aria-expanded={recentOpen} onClick={() => setRecentOpen(value => !value)}><span>RECENT QUERIES</span><span aria-hidden="true">{recentOpen ? '▾' : '▸'}</span></button>
      {recentOpen && (recentQueries.length ? recentQueries.map((entry, index) => <button key={`${entry.conn.id}:${entry.at}:${index}`} type="button" class="recent-query" title={entry.sql} onClick={() => openRecentQuery(entry.conn.id, entry.sql)}><span>{entry.sql.replace(/\s+/g, ' ').trim().slice(0, 40) || '(empty query)'}</span><time>{relativeTime(entry.at)}</time></button>) : <div class="recent-query-empty">No recent queries</div>)}
    </section>
    <div class="explorer-resizer" role="separator" aria-orientation="vertical" aria-label="Resize explorer" onPointerDown={event => {
      const startX = event.clientX, startWidth = width
      let finalWidth = startWidth
      event.currentTarget.setPointerCapture(event.pointerId)
      const move = (moveEvent: PointerEvent) => {
        const next = Math.max(180, Math.min(520, startWidth + moveEvent.clientX - startX))
        finalWidth = next
        setWidth(next)
      }
      const finish = () => {
        window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', finish)
        void orca.storage.set('ui:explorerWidth', finalWidth as import('orca/host').JsonValue).catch(() => {})
      }
      window.addEventListener('pointermove', move); window.addEventListener('pointerup', finish, { once: true })
    }} />
    {menu && <>
      <button class="menu-dismiss" aria-label="Close context menu" onClick={() => setMenu(null)} />
      <div class="context-menu" role="menu" style={{ left: `${menu.x}px`, top: `${menu.y}px` }}>
        {menuItems(menu.node).map(item => <button role="menuitem" key={item.action} disabled={item.action === 'delete' && readOnlyDoc.value} onClick={() => void runMenuAction(item.action, menu.node)}>{item.label}</button>)}
      </div>
    </>}
  </aside>
}

function TreeBranch(props: {
  node: TreeNode; state: TreeState; level: number; parentId: string | null; connState?: string;
  onToggle(node: TreeNode): void; onOpen(node: TreeNode): void; onContext(event: MouseEvent, node: TreeNode): void;
  onRetry(node: TreeNode): Promise<void>; focusedId: string | null; setFocusedId(id: string): void
}) {
  const { node, state } = props
  const current: NodeLoadState = state[node.id] ?? { status: node.children ? 'loaded' : 'idle' }
  const children = node.children ?? current.children ?? []
  const expandable = nodeCanExpand(node)
  const expanded = Boolean(current.expanded || node.expanded)
  return <div class="tree-branch" key={node.id}>
    <div class="tree-row" role="treeitem" data-node-id={node.id} data-parent-id={props.parentId ?? ''} aria-expanded={expandable ? expanded : undefined} aria-level={props.level} style={{ paddingLeft: `${treeIndentPx(props.level)}px` }} tabIndex={props.focusedId === node.id || props.focusedId === null && node.kind === 'connection' ? 0 : -1}
      onFocus={() => props.setFocusedId(node.id)} onDblClick={() => { if (node.kind === 'object' || node.kind === 'redis-key' || node.kind === 'mongo-collection') props.onOpen(node) }} onKeyDown={event => { if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') { event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); props.onContext(new MouseEvent('contextmenu', { clientX: rect.left + 20, clientY: rect.bottom }), node) } }}
      onContextMenu={event => props.onContext(event, node)} onClick={event => {
        // Tables and views open on double-click and expand from the caret, so a double-click
        // never flashes their column groups open. Other rows toggle once, ignoring the second click.
        if (event.detail > 1) return
        if (node.kind === 'object' || node.kind === 'redis-key' || node.kind === 'mongo-index') return
        if (expandable) props.onToggle(node)
      }}>
      <span class="tree-caret" onClick={event => {
        if (node.kind !== 'object' || !expandable) return
        event.stopPropagation()
        if (event.detail <= 1) props.onToggle(node)
      }}>{expandable ? expanded ? '▾' : '▸' : '·'}</span>
      {node.kind === 'connection' && <span class={`connection-dot ${connectionColor(node.connId)}`} />}
      <span class={`tree-label ${node.kind}`}>{node.label}</span>
      {node.columnType && <span class="tree-column-meta"><span class="tree-column-type">{node.columnType}</span>{node.isPrimaryKey && <span>PK</span>}{node.isForeignKey && <span>FK</span>}</span>}
      {node.keyType && <span class="tree-column-meta"><span class="tree-column-type">{node.keyType}</span>{node.ttl !== undefined && <span>{node.ttl < 0 ? '∞' : `${node.ttl}s`}</span>}</span>}
      {node.kind === 'connection' && <span class="driver-label">{driverName(node.connId)}</span>}
      {node.kind === 'connection' && props.connState && props.connState !== 'idle' && <span class={`connection-status ${props.connState}`} title={props.connState}>{props.connState === 'connected' ? '●' : props.connState === 'error' ? '!' : '◌'}</span>}
      {node.kind === 'connection' && isReadOnly(node.connId) && <span title="Read only" aria-label="Read only">🔒</span>}
      {current.status === 'loading' && <span class="spinner small-spinner" aria-label="Loading" />}
    </div>
    {expanded && current.status === 'error' && <div class="tree-error" role="alert"><span>{current.error}</span><button onClick={() => void props.onRetry(node)}>Retry</button></div>}
    {expanded && current.status === 'loaded' && children.map(child => <TreeBranch key={child.id} {...props} node={child} level={childTreeLevel(props.level)} parentId={node.id} connState={undefined} />)}
  </div>
}

function filterSchemas(conn: ConnectionConfig, schemas: SchemaInfo[]): SchemaInfo[] {
  return schemas.filter(schema => conn.schemas ? conn.schemas.includes(schema.name) : !schema.isSystem)
}
function menuItems(node: TreeNode): { action: string; label: string }[] {
  if (node.kind === 'connection') return [{ action: 'new-console', label: 'New console' }, { action: 'edit', label: 'Edit connection' }, ...(node.connId && ['redis', 'mongodb'].includes(driverName(node.connId)) ? [] : [{ action: 'schema-filter', label: 'Schema filter' }]), { action: 'refresh', label: 'Refresh' }, { action: 'disconnect', label: 'Disconnect' }, { action: 'delete', label: 'Delete connection' }]
  if (node.kind === 'object') return [{ action: 'open', label: node.objectKind === 'table' ? 'Open table' : 'Open DDL' }, { action: 'new-console', label: 'New console' }, { action: 'ddl', label: 'Show DDL' }, { action: 'copy', label: 'Copy name' }, { action: 'refresh', label: 'Refresh' }]
  if (node.kind === 'redis-key') return [{ action: 'open', label: 'Open key' }, { action: 'copy', label: 'Copy key' }, { action: 'refresh', label: 'Refresh' }]
  if (node.kind === 'mongo-collection') return [{ action: 'open', label: 'Open collection' }, { action: 'new-console', label: 'New console' }, { action: 'copy', label: 'Copy name' }, { action: 'refresh', label: 'Refresh' }]
  if (node.kind === 'detail') return [{ action: 'copy', label: 'Copy name' }]
  if (node.kind === 'schema') return [{ action: 'new-console', label: 'New console' }, { action: 'copy', label: 'Copy name' }, { action: 'refresh', label: 'Refresh' }]
  return [{ action: 'copy', label: 'Copy name' }, { action: 'refresh', label: 'Refresh' }]
}
function allNodes(nodes: TreeNode[], state: TreeState): TreeNode[] { return nodes.flatMap(node => [node, ...allNodes(state[node.id]?.children ?? node.children ?? [], state)]) }
function connectionColor(id?: string): string { return doc.value.connections.find(conn => conn.id === id)?.color ?? '' }
function driverName(id?: string): string { return doc.value.connections.find(conn => conn.id === id)?.driver ?? '' }
function isReadOnly(id?: string): boolean { return Boolean(doc.value.connections.find(conn => conn.id === id)?.readOnly) }
function relativeTime(at: string): string {
  const elapsed = Math.max(0, Date.now() - Date.parse(at))
  if (!Number.isFinite(elapsed)) return ''
  if (elapsed < 60_000) return 'now'
  if (elapsed < 3_600_000) return `${Math.floor(elapsed / 60_000)}m`
  if (elapsed < 86_400_000) return `${Math.floor(elapsed / 3_600_000)}h`
  return `${Math.floor(elapsed / 86_400_000)}d`
}
