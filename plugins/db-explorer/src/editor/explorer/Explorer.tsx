import { useEffect, useMemo, useState } from 'preact/hooks'
import type { ConnectionConfig, ObjectKind, SchemaInfo } from '../../shared/model.ts'
import { doc, readOnlyDoc, updateDoc } from '../store/doc.ts'
import { activeTabId, newConsole, openTab, tabs, type TabState } from '../store/tabs.ts'
import type { EditorServices } from '../services.ts'
import { activeActivity, explorerSnapshot, historyInsertRequest, sidebarExpanded } from '../shell/state.ts'
import { buildTree, childTreeLevel, reduceTree, supportsMaterializedViews, treeIndentPx, type NodeLoadState, type TreeAction, type TreeNode, type TreeState } from './tree-model.ts'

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
  return node.kind !== 'detail'
}

export function Explorer({ services, onAddConnection }: Props) {
  const connections = doc.value.connections
  const roots = useMemo(() => buildTree(connections.map(conn => ({ id: conn.id, conn }))), [connections])
  const [state, setState] = useState<TreeState>({})
  const [filter, setFilter] = useState('')
  const [menu, setMenu] = useState<MenuState>(null)
  const [width, setWidth] = useState(260)
  const [connStates, setConnStates] = useState<Record<string, ConnState>>({})
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [recentQueries, setRecentQueries] = useState<Array<{ conn: ConnectionConfig; sql: string; at: string; elapsedMs: number; ok: boolean }>>([])
  const [recentOpen, setRecentOpen] = useState(true)

  useEffect(() => { explorerSnapshot.value = { roots, state } }, [roots, state])

  useEffect(() => {
    const refresh = () => setState({})
    window.addEventListener('dbx:refresh-explorer', refresh)
    return () => window.removeEventListener('dbx:refresh-explorer', refresh)
  }, [])

  useEffect(() => {
    let alive = true
    const reload = () => {
      void Promise.all(connections.map(async conn => {
        const value = await orca.storage.get(`history:${conn.id}`).catch(() => null)
        if (!Array.isArray(value)) return []
        return value.filter((entry): entry is { sql: string; at: string; elapsedMs: number; ok: boolean } =>
          typeof entry === 'object' && entry !== null && typeof (entry as { sql?: unknown }).sql === 'string' &&
          typeof (entry as { at?: unknown }).at === 'string' && typeof (entry as { elapsedMs?: unknown }).elapsedMs === 'number' &&
          typeof (entry as { ok?: unknown }).ok === 'boolean').map(entry => ({ conn, ...entry }))
      })).then(groups => {
        if (alive) setRecentQueries(groups.flat().sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 3))
      })
    }
    reload()
    window.addEventListener('dbx:history-updated', reload)
    return () => { alive = false; window.removeEventListener('dbx:history-updated', reload) }
  }, [connections.map(conn => conn.id).join(':')])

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
        const result = await services.withPassword(conn, () => services.request('meta.schemas', { conn }))
        children = filterSchemas(conn, result.schemas).map(schema => ({
          id: `schema:${conn.id}:${schema.name}`, label: schema.name, kind: 'schema', connId: conn.id, schema: schema.name
        }))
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
    if (action === 'new-console' && conn) { newConsole(conn.id); return }
    if (action === 'open' && node.kind === 'object') { openObject(node); return }
    if (action === 'ddl' && node.kind === 'object') {
      openTab({ kind: 'ddl', id: `ddl:${node.connId}:${node.schema}:${node.name}:${node.objectKind}`, connId: node.connId!, schema: node.schema!, name: node.name!, objectKind: node.objectKind!, title: `DDL: ${node.name}` }); return
    }
    if (action === 'copy') {
      const copied = services.copyText(node.name ?? node.label)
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
    let tab = tabs.value.find((item): item is Extract<TabState, { kind: 'console' }> => item.kind === 'console' && item.connId === connId)
    if (!tab) tab = newConsole(connId)
    activeTabId.value = tab.id
    historyInsertRequest.value = { consoleId: tab.consoleId, sql, nonce: Date.now() }
    activeActivity.value = 'database'
    sidebarExpanded.value = true
  }

  return <aside class="explorer" style={{ width: `${width}px` }} aria-label="Database explorer">
    <div class="explorer-toolbar">
      <span class="explorer-title">DATABASE</span>
      <button type="button" class="icon-button" aria-label="Add connection" title="Add connection" disabled={readOnlyDoc.value} onClick={onAddConnection}>＋</button>
      <button type="button" class="icon-button" aria-label="Refresh all" title="Refresh all" onClick={() => window.dispatchEvent(new Event('dbx:refresh-explorer'))}>⟳</button>
      <input aria-label="Filter connections and objects" placeholder="Filter" value={filter} onInput={event => setFilter(event.currentTarget.value)} />
    </div>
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
      onFocus={() => props.setFocusedId(node.id)} onDblClick={() => node.kind === 'object' ? props.onOpen(node) : props.onToggle(node)} onKeyDown={event => { if (event.key === 'ContextMenu' || event.shiftKey && event.key === 'F10') { event.preventDefault(); const rect = event.currentTarget.getBoundingClientRect(); props.onContext(new MouseEvent('contextmenu', { clientX: rect.left + 20, clientY: rect.bottom }), node) } }}
      onContextMenu={event => props.onContext(event, node)} onClick={() => expandable ? props.onToggle(node) : node.kind === 'object' ? props.onOpen(node) : undefined}>
      <span class="tree-caret">{expandable ? expanded ? '▾' : '▸' : '·'}</span>
      {node.kind === 'connection' && <span class={`connection-dot ${connectionColor(node.connId)}`} />}
      <span class={`tree-label ${node.kind}`}>{node.label}</span>
      {node.columnType && <span class="tree-column-meta"><span class="tree-column-type">{node.columnType}</span>{node.isPrimaryKey && <span>PK</span>}{node.isForeignKey && <span>FK</span>}</span>}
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
  if (node.kind === 'connection') return [{ action: 'new-console', label: 'New console' }, { action: 'edit', label: 'Edit connection' }, { action: 'schema-filter', label: 'Schema filter' }, { action: 'refresh', label: 'Refresh' }, { action: 'disconnect', label: 'Disconnect' }, { action: 'delete', label: 'Delete connection' }]
  if (node.kind === 'object') return [{ action: 'open', label: node.objectKind === 'table' ? 'Open table' : 'Open DDL' }, { action: 'new-console', label: 'New console' }, { action: 'ddl', label: 'Show DDL' }, { action: 'copy', label: 'Copy name' }, { action: 'refresh', label: 'Refresh' }]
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
