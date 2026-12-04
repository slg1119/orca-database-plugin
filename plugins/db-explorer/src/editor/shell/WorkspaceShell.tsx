import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import { displayCell } from '../../shared/format.ts'
import type { ConnectionConfig } from '../../shared/model.ts'
import type { QueryHistoryEntry } from '../console/logic.ts'
import type { EditorServices } from '../services.ts'
import { Explorer } from '../explorer/Explorer.tsx'
import { Dialogs } from '../dialogs/Dialogs.tsx'
import { activeTabId, closeTab, newConsole, newNoSqlConsole, openTab, tabs, type TabState } from '../store/tabs.ts'
import { doc, docSyncError, readOnlyDoc } from '../store/doc.ts'
import { handleCloseTabShortcut, isMacOSPlatform } from '../keyboard.ts'
import { tabStorageKey } from '../store/tab-persistence.ts'
import { LIMITS } from '../../shared/protocol.ts'
import { tabViews } from '../app/registry.tsx'
import {
  ACTIVITY_REGISTRY,
  buildPaletteIndex,
  filterPaletteIndex,
  isInspectorOpen,
  statusBarContent,
  toggleInspector,
  type PaletteItem,
} from './logic.ts'
import {
  activeActivity,
  activeConsoleTools,
  activeCursor,
  activeResultStatus,
  explorerSnapshot,
  gridInspectorSelection,
  historyInsertRequest,
  inspectorOpenByTab,
  mergeConnectionHistory,
  openHistoryQuery,
  queryHistoryByConnection,
  selectConsoleForConnection,
  setInspectorOpen,
  sidebarExpanded,
} from './state.ts'

type Props = { services: EditorServices; onAddConnection(): void }

const svg = (name: 'database' | 'history' | 'search' | 'inspector' | 'chevron') => {
  if (name === 'database') return <svg viewBox="0 0 24 24" aria-hidden="true"><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v14c0 1.7 3.6 3 8 3s8-1.3 8-3V5M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3"/></svg>
  if (name === 'history') return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2M4 5v4h4"/></svg>
  if (name === 'search') return <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/></svg>
  if (name === 'inspector') return <svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M15 4v16"/></svg>
  return <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>
}

function connectionClass(conn: ConnectionConfig | undefined): string {
  return conn?.color ? `connection-dot ${conn.color}` : 'connection-dot'
}

function driverLabel(conn: ConnectionConfig | undefined): string {
  if (!conn) return 'No connection'
  return conn.driver === 'postgres' ? 'PostgreSQL' : conn.driver === 'mysql' ? 'MySQL'
    : conn.driver === 'oracle' ? 'Oracle' : conn.driver === 'sqlite' ? 'SQLite' : conn.driver === 'sqlserver' ? 'SQL Server'
      : conn.driver === 'clickhouse' ? 'ClickHouse' : conn.driver === 'redis' ? 'Redis' : 'MongoDB'
}

function activeTab(): TabState | undefined {
  return tabs.value.find(tab => tab.id === activeTabId.value)
}

function activeConnectionId(): string | null {
  return activeTab()?.connId ?? activeConsoleTools.value?.conn.id ?? doc.value.connections[0]?.id ?? null
}

function workspaceKey(): string {
  return tabStorageKey(doc.value.connections.map(conn => conn.id))
}

function inspectorKey(tabId: string): string {
  return `${workspaceKey()}:${tabId}`
}

function closeAndFocus(id: string) {
  closeTab(id)
  requestAnimationFrame(() => {
    const nextTab = activeTabId.value
    document.getElementById(nextTab ? `tab-${nextTab}` : 'command-trigger')?.focus()
  })
}

function TopToolbar({ onAddConnection }: { onAddConnection(): void }) {
  const connections = doc.value.connections
  const current = activeTab()
  const selectedConnId = activeConnectionId()
  const conn = connections.find(item => item.id === selectedConnId)
  const consoleTools = activeConsoleTools.value
  const isConsole = current?.kind === 'console' && Boolean(consoleTools && consoleTools.conn.id === current.connId)
  const isNoSqlConsole = current?.kind === 'nosql-console'
  const isNoSql = isNoSqlConsole || conn?.driver === 'redis' || conn?.driver === 'mongodb'
  const inspectorOpen = isInspectorOpen(inspectorOpenByTab.value, current ? inspectorKey(current.id) : null)

  function selectConnection(connId: string) {
    const conn = connections.find(item => item.id === connId)
    const existing = tabs.value.find(tab => (tab.kind === 'console' || tab.kind === 'nosql-console') && tab.connId === connId && (conn?.driver === 'redis' || conn?.driver === 'mongodb' ? tab.kind === 'nosql-console' : tab.kind === 'console'))
    if (existing) activeTabId.value = existing.id
    else if (conn?.driver === 'redis' || conn?.driver === 'mongodb') newNoSqlConsole(connId)
    else newConsole(connId)
  }

  function toggleCurrentInspector() {
    if (!current) return
    const key = inspectorKey(current.id)
    setInspectorOpen(key, toggleInspector(inspectorOpenByTab.value, key)[key] ?? true)
  }

  return <header class="ide-toolbar">
    <div class="ide-brand" aria-label="DB Explorer database workspace">
      <span class="ide-brand-mark">DB</span><span class="ide-brand-copy"><strong>DB Explorer</strong><small>Database workspace</small></span>
    </div>
    <span class="ide-toolbar-divider" aria-hidden="true" />
    <label class="toolbar-select connection-picker" title={conn ? `${conn.name} · ${driverLabel(conn)}` : 'No connection'}>
      <span class={connectionClass(conn)} aria-hidden="true" />
      <span class="connection-picker-copy" aria-hidden="true">
        <span class="connection-picker-name">{conn?.name ?? 'No connection'}</span>
        {conn && <small class="connection-picker-engine">{driverLabel(conn)}</small>}
      </span>
      <span class="connection-picker-chevron" aria-hidden="true">⌄</span>
      <select class="connection-picker-select" aria-label="Connection" value={selectedConnId ?? ''} disabled={!connections.length} onChange={event => selectConnection(event.currentTarget.value)}>
        {!connections.length && <option value="">No connection</option>}
        {connections.map(item => <option key={item.id} value={item.id}>{item.name} · {driverLabel(item)}</option>)}
      </select>
    </label>
    {!isNoSql && <label class="toolbar-select schema-picker">
      <select aria-label="Schema" value={consoleTools?.schema ?? (current?.kind === 'table' || current?.kind === 'ddl' ? current.schema : '')} disabled={!isConsole || !consoleTools?.schemas.length} onChange={event => consoleTools?.chooseSchema(event.currentTarget.value)}>
        {!consoleTools?.schemas.length && (current?.kind === 'table' || current?.kind === 'ddl'
          ? <option value={current.schema}>{current.schema}</option>
          : <option value="">Schema</option>)}
        {consoleTools?.schemas.map(item => <option key={item.name} value={item.name}>{item.name}</option>)}
      </select>
    </label>}
    {conn?.readOnly ? <span class="toolbar-mode readonly">Read only</span> : isNoSql ? <span class="toolbar-mode">Writes ask first</span> : <span class="toolbar-mode">Tx: Auto</span>}
    <div class="toolbar-spacer" />
    <button type="button" class="command-trigger" id="command-trigger" aria-label="Open command palette" onClick={() => window.dispatchEvent(new Event('dbx:open-palette'))}>
      {svg('search')}<span>Search tables, run commands</span><kbd>{isMacOSPlatform() ? '⌘K' : 'Ctrl+K'}</kbd>
    </button>
    {!isNoSql && <button type="button" class="ide-run primary" disabled={!isConsole || consoleTools?.isRunning} onClick={() => consoleTools?.run()} title="Run statement (Mod+Enter)">▶ Run</button>}
    {!isNoSql && <button type="button" class="ide-run-secondary" disabled={!isConsole || consoleTools?.isRunning} onClick={() => consoleTools?.runScript()} title="Run script (Shift+Mod+Enter)">Script</button>}
    {isConsole && consoleTools?.isRunning && <button type="button" class="ide-cancel" onClick={() => consoleTools.cancel()}>Cancel</button>}
    {isConsole && consoleTools && <label class="max-rows-picker"><span>Rows</span><select aria-label="Maximum result rows" value={consoleTools.maxRows} onChange={event => consoleTools.setMaxRows(Number(event.currentTarget.value))}>{LIMITS.maxRowsChoices.map(value => <option key={value} value={value}>{value.toLocaleString()}</option>)}</select></label>}
    {current && <button type="button" class={`icon-button inspector-toggle ${inspectorOpen ? 'is-active' : ''}`} aria-label="Toggle inspector" aria-pressed={inspectorOpen} title="Toggle inspector" onClick={toggleCurrentInspector}>{svg('inspector')}</button>}
    {readOnlyDoc.value && <span class="readonly-banner">Document is read only</span>}
    {!connections.length && <button type="button" class="ide-add-first" disabled={readOnlyDoc.value} onClick={onAddConnection}>＋ Add connection</button>}
  </header>
}

function ActivitySidebar({ services, onAddConnection }: Props) {
  const connections = doc.value.connections
  const histories = queryHistoryByConnection.value
  const history = connections.flatMap(conn => (histories[conn.id] ?? []).map(entry => ({ conn, ...entry })))
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
  const currentActivity = activeActivity.value
  const expanded = sidebarExpanded.value

  useEffect(() => {
    let alive = true
    const reload = async () => {
      const loaded = await Promise.all(connections.map(async conn => {
        const value = await orca.storage.get(`history:${conn.id}`).catch(() => null)
        const entries = Array.isArray(value) ? value.filter((entry): entry is QueryHistoryEntry =>
          typeof entry === 'object' && entry !== null && typeof (entry as { sql?: unknown }).sql === 'string' &&
          typeof (entry as { at?: unknown }).at === 'string' && typeof (entry as { elapsedMs?: unknown }).elapsedMs === 'number' &&
          typeof (entry as { ok?: unknown }).ok === 'boolean') : []
        return { connId: conn.id, entries }
      }))
      if (alive) for (const { connId, entries } of loaded) mergeConnectionHistory(connId, entries)
    }
    void reload()
    const compact = window.matchMedia('(max-width: 900px)')
    const collapseOnCompact = () => { if (compact.matches) sidebarExpanded.value = false }
    collapseOnCompact()
    compact.addEventListener('change', collapseOnCompact)
    return () => { alive = false; compact.removeEventListener('change', collapseOnCompact) }
  }, [connections.map(conn => conn.id).join(':')])

  const chooseActivity = (id: 'database' | 'history') => {
    if (currentActivity === id) sidebarExpanded.value = !expanded
    else { activeActivity.value = id; sidebarExpanded.value = true }
  }

  function reopenHistory(connId: string, sql: string) {
    openHistoryQuery(connId, sql)
  }

  return <div class="workspace-navigation" data-expanded={expanded ? 'true' : 'false'}>
    <nav class="activity-bar" role="tablist" aria-label="Workspace views">
      {ACTIVITY_REGISTRY.map(item => <button key={item.id} type="button" role="tab" aria-label={item.label} aria-selected={currentActivity === item.id} title={item.label} class={`activity-button ${currentActivity === item.id ? 'active' : ''}`} onClick={() => chooseActivity(item.id)}>
        {svg(item.icon)}<span class="activity-active-indicator" />
      </button>)}
      <div class="activity-spacer" />
      <button type="button" class="activity-button add-connection-activity" aria-label="Add connection" title="Add connection" disabled={readOnlyDoc.value} onClick={onAddConnection}>＋</button>
    </nav>
    <aside class="workspace-sidebar" aria-label={currentActivity === 'database' ? 'Database explorer' : 'Query history'}>
      <div hidden={currentActivity !== 'database'}><Explorer services={services} onAddConnection={onAddConnection} /></div>
      <div class="history-sidebar" hidden={currentActivity !== 'history'}>
        <header class="sidebar-heading"><span>QUERY HISTORY</span><span>{history.length}</span></header>
        {!history.length ? <div class="sidebar-empty">Queries run in a console will appear here.</div> : <div class="history-list" aria-label="Query history list">
          {history.map((entry, index) => <button key={`${entry.conn.id}:${entry.at}:${index}`} type="button" class="history-entry" onClick={() => reopenHistory(entry.conn.id, entry.sql)} title={entry.sql}>
            <span class="history-entry-sql">{shortSql(entry.sql)}</span>
            <span class="history-entry-meta"><span class={entry.ok ? 'history-ok' : 'history-error'}>{entry.ok ? 'Success' : 'Error'}</span><span>{entry.conn.name}</span><time>{relativeTime(entry.at)}</time></span>
          </button>)}
        </div>}
      </div>
    </aside>
  </div>
}

function shortSql(sql: string): string { return sql.replace(/\s+/g, ' ').trim().slice(0, 90) || '(empty query)' }
function relativeTime(at: string): string {
  const age = Math.max(0, Date.now() - Date.parse(at))
  if (!Number.isFinite(age)) return ''
  if (age < 60_000) return 'now'
  if (age < 3_600_000) return `${Math.floor(age / 60_000)}m`
  if (age < 86_400_000) return `${Math.floor(age / 3_600_000)}h`
  return `${Math.floor(age / 86_400_000)}d`
}

function EditorWorkspace({ onAddConnection, services }: { onAddConnection(): void; services: EditorServices }) {
  const connections = doc.value.connections
  const values = tabs.value
  const activeId = activeTabId.value
  const current = values.find(tab => tab.id === activeId)
  const currentConn = connections.find(conn => conn.id === current?.connId)

  function renderTab(tab: TabState) {
    if (tab.kind === 'connection' && !tab.connId) return <div class="empty-view"><h1>New connection</h1><button class="primary" onClick={onAddConnection}>Create connection</button></div>
    const conn = connections.find(item => item.id === tab.connId)
    if (!conn) return <div class="empty-view"><h1>Connection unavailable</h1><p>This tab belongs to a connection that no longer exists.</p></div>
    const View = tabViews[tab.kind]
    return View ? <View tab={tab} conn={conn} services={services} isActive={tab.id === activeId} /> : null
  }

  // Connection tabs follow renames; other tabs keep the title they were opened with.
  const titleOf = (tab: typeof values[number]) => {
    if (tab.kind !== 'connection') return tab.title
    const name = connections.find(item => item.id === tab.connId)?.name
    return name ? `Connection: ${name}` : tab.title
  }

  return <main class="editor-workspace">
    {values.length > 0 && <div class="tab-strip" role="tablist" aria-label="Open database views">
      <div class="tab-list-scroll">
        {values.map(tab => <div class={`tab-chip ${activeId === tab.id ? 'active' : ''}`} key={tab.id} role="presentation" onAuxClick={event => { if (event.button === 1) { event.preventDefault(); closeAndFocus(tab.id) } }}>
          <button type="button" id={`tab-${tab.id}`} role="tab" aria-controls={`panel-${tab.id}`} aria-selected={activeId === tab.id} onClick={() => { activeTabId.value = tab.id }} title={titleOf(tab)}>
            <span class={`tab-kind tab-kind-${tab.kind}`} aria-hidden="true">{tab.kind === 'console' || tab.kind === 'nosql-console' ? '›_' : tab.kind === 'table' || tab.kind === 'mongo-collection' ? '▦' : tab.kind === 'redis-key' ? '◇' : tab.kind === 'ddl' ? '{ }' : '⚙'}</span><span class="tab-title">{titleOf(tab)}</span>
          </button>
          <button class="tab-close" type="button" aria-label={`Close ${titleOf(tab)}`} title={isMacOSPlatform() ? 'Close tab (⇧⌘W)' : 'Close tab (Ctrl+Shift+W)'} onClick={event => { event.stopPropagation(); closeAndFocus(tab.id) }}>×</button>
        </div>)}
      </div>
      {connections.length > 0 && <button id="tab-add" class="icon-button tab-add" type="button" aria-label="Add connection" title="Add connection" onClick={onAddConnection} disabled={readOnlyDoc.value}>＋</button>}
    </div>}
    {current && <div class="editor-breadcrumb" aria-label="Current location">
      {currentConn && <><span>{currentConn.name} · {driverLabel(currentConn)}</span><span aria-hidden="true">›</span></>}
      {(current.kind === 'table' || current.kind === 'ddl') && <><span>{current.schema}</span><span aria-hidden="true">›</span><strong>{current.kind === 'table' ? current.table : current.name}</strong></>}
      {current.kind === 'mongo-collection' && <><span>{current.database}</span><span aria-hidden="true">›</span><strong>{current.collection}</strong></>}
      {current.kind === 'redis-key' && <><span>DB {current.databaseIndex}</span><span aria-hidden="true">›</span><strong>{current.key}</strong></>}
      {(current.kind === 'console' || current.kind === 'nosql-console') && <strong>{current.title}</strong>}
      {current.kind === 'connection' && <strong>{titleOf(current)}</strong>}
    </div>}
    <div class="tab-content">
      {values.length > 0 ? values.map(tab => <div class="tab-panel" id={`panel-${tab.id}`} key={tab.id} role="tabpanel" aria-labelledby={`tab-${tab.id}`} hidden={activeId !== tab.id}>{renderTab(tab)}</div>) : connections.length === 0 ? <div class="welcome-state">
        <div class="welcome-art"><span>⌘</span><i>▧</i></div>
        <p class="eyebrow">A DATABASE WORKSPACE</p><h1>Bring your databases together.</h1>
        <p>Add a PostgreSQL, MySQL, Oracle, Redis, or MongoDB connection to browse database objects and run commands.</p>
        <button type="button" class="primary large" onClick={onAddConnection} disabled={readOnlyDoc.value}>Add connection</button>
      </div> : <div class="empty-view"><div class="empty-glyph">◈</div><h1>Choose a database object</h1><p>Open a table, view its DDL, or start a console from the explorer.</p><button type="button" onClick={onAddConnection} disabled={readOnlyDoc.value}>Add connection</button></div>}
    </div>
  </main>
}

function InspectorPanel({ services }: { services: EditorServices }) {
  const current = activeTab()
  const key = current ? inspectorKey(current.id) : null
  const opened = isInspectorOpen(inspectorOpenByTab.value, key)
  const [activePanel, setActivePanel] = useState<'record' | 'column' | 'ddl'>('record')
  const [ddl, setDdl] = useState<{ key: string; text: string; error?: string } | null>(null)
  const [loading, setLoading] = useState(false)
  const connections = doc.value.connections
  const conn = connections.find(item => item.id === current?.connId)
  const selection = gridInspectorSelection.value?.tabId === current?.id ? gridInspectorSelection.value : null
  const selectedColumn = selection?.columnIndex === null || selection?.columnIndex === undefined ? null : selection.columns[selection.columnIndex] ?? null
  const object = current?.kind === 'table'
    ? { schema: current.schema, name: current.table, objectKind: 'table' as const }
    : current?.kind === 'ddl' ? { schema: current.schema, name: current.name, objectKind: current.objectKind } : null
  const ddlKey = object && conn ? `${conn.id}:${object.schema}:${object.name}:${object.objectKind}` : ''

  useEffect(() => {
    if (!current || !key) return
    let alive = true
    void orca.storage.get(`ui:inspector:${key}`).then(value => {
      if (alive && typeof value === 'boolean') inspectorOpenByTab.value = { ...inspectorOpenByTab.value, [key]: value }
    }).catch(() => {})
    return () => { alive = false }
  }, [key])

  useEffect(() => {
    if (activePanel !== 'ddl' || !object || !conn) return
    if (ddl?.key === ddlKey) return
    let alive = true
    setLoading(true)
    setDdl(null)
    void services.withPassword(conn, () => services.request('meta.ddl', { conn, schema: object.schema, name: object.name, kind: object.objectKind }))
      .then(result => { if (alive) setDdl({ key: ddlKey, text: result.ddl }) })
      .catch(error => { if (alive) setDdl({ key: ddlKey, text: '', error: error instanceof Error ? error.message : String(error) }) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [activePanel, conn?.id, ddlKey])

  if (!current || !opened) return null
  const row = selection?.row
  const titleForTab = activePanel === 'record' ? 'Record' : activePanel === 'column' ? 'Column' : 'DDL'
  return <aside class="inspector-panel" aria-label="Inspector">
    <div class="inspector-tabs" role="tablist" aria-label="Inspector views">
      {(['record', 'column', 'ddl'] as const).map(panel => <button type="button" role="tab" aria-selected={activePanel === panel} class={activePanel === panel ? 'active' : ''} key={panel} onClick={() => setActivePanel(panel)}>{panel === 'record' ? 'Record' : panel === 'column' ? 'Column' : 'DDL'}</button>)}
      <button type="button" class="icon-button inspector-close" aria-label="Hide inspector" title="Hide inspector" onClick={() => key && setInspectorOpen(key, false)}>×</button>
    </div>
    <div class="inspector-content" key={`${current.id}:${activePanel}`}>
      {activePanel === 'record' && (row && selection ? <>
        <h2>Row {selection.rowIndex! + 1}</h2>
        {selection.documentJson && <pre class="inspector-document-json">{selection.documentJson}</pre>}
        {!selection.documentJson && selection.columns.map((column, index) => <label class="inspector-field" key={`${column.name}:${index}`}><span>{column.name} · {column.type}</span><input readOnly aria-label={`${column.name} · ${column.type}`} value={displayCell(row[index] ?? null)} /></label>)}
      </> : <div class="inspector-empty"><strong>No row selected</strong><span>Select a row in the result grid to inspect its values.</span></div>)}
      {activePanel === 'column' && (selectedColumn ? <>
        <h2>{selectedColumn.name}</h2>
        <dl class="inspector-meta"><div><dt>Type</dt><dd>{selectedColumn.type}</dd></div><div><dt>Nullable</dt><dd>{selectedColumn.nullable === undefined ? 'Unknown' : selectedColumn.nullable ? 'Yes' : 'No'}</dd></div><div><dt>Primary key</dt><dd>{selectedColumn.isPrimaryKey ? 'Yes' : 'No'}</dd></div></dl>
      </> : <div class="inspector-empty"><strong>No column selected</strong><span>Select a cell to inspect its column metadata.</span></div>)}
      {activePanel === 'ddl' && (!object ? <div class="inspector-empty"><strong>No table selected</strong><span>Open a table or DDL tab to inspect its definition.</span></div> : loading ? <p class="loading-line"><span class="spinner" /> Loading DDL…</p> : ddl?.error ? <div class="error-panel" role="alert">{ddl.error}</div> : ddl?.key === ddlKey ? <pre class="inspector-ddl">{ddl.text}</pre> : <div class="inspector-empty"><strong>DDL not loaded</strong><span>Select this tab to load the current object's DDL.</span></div>)}
      <span class="inspector-active-tab" aria-hidden="true">{titleForTab}</span>
    </div>
  </aside>
}

function StatusBar() {
  const current = activeTab()
  const conn = doc.value.connections.find(item => item.id === (current?.connId ?? activeConnectionId()))
  const tools = activeConsoleTools.value
  const metrics = activeResultStatus.value.tabId === current?.id ? activeResultStatus.value : null
  const cursor = activeCursor.value?.tabId === current?.id ? activeCursor.value : null
  const content = statusBarContent({
    connectionName: conn?.name,
    driver: conn?.driver,
    schema: tools && conn && tools.conn.id === conn.id ? tools.schema : current?.kind === 'table' || current?.kind === 'ddl' ? current.schema : null,
    transactionMode: conn?.readOnly ? 'Read only' : current?.kind === 'nosql-console' || current?.kind === 'redis-key' || current?.kind === 'mongo-collection' ? 'NoSQL' : 'Tx: Auto',
    line: cursor?.line,
    column: cursor?.column,
    rowCount: metrics?.rowCount,
    elapsedMs: metrics?.elapsedMs,
  })
  const location = current?.kind === 'redis-key' ? `Redis DB ${current.databaseIndex}`
    : current?.kind === 'mongo-collection' ? `${current.database}.${current.collection}`
      : current?.kind === 'nosql-console' ? conn?.driver === 'redis' ? `Redis DB ${conn.redis?.databaseIndex ?? 0}` : conn?.database ?? 'MongoDB'
        : `Schema: ${content.schema}`
  return <footer class="ide-statusbar">
    {conn && <span class="status-connection" title={`${conn.name} · ${driverLabel(conn)}`}><i class={connectionClass(conn)} />{content.connection}</span>}
    <span class="status-segment status-schema">{location === 'Schema: —' ? 'Schema: —' : location}</span>
    {content.transaction && <span class="status-segment">{content.transaction}</span>}
    <span class="status-spacer" />
    {content.cursor && <span class="status-segment">{content.cursor}</span>}
    {content.result && <span class="status-segment">{content.result}</span>}
  </footer>
}

function CommandPalette({ onAddConnection }: { onAddConnection(): void }) {
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const histories = queryHistoryByConnection.value
  const items = useMemo(() => buildPaletteIndex(tabs.value, doc.value.connections, explorerSnapshot.value.roots, explorerSnapshot.value.state, histories), [tabs.value, doc.value.connections, explorerSnapshot.value, histories])
  const filtered = useMemo(() => filterPaletteIndex(items, query), [items, query])

  function close() {
    setOpen(false)
    setQuery('')
    requestAnimationFrame(() => document.getElementById('command-trigger')?.focus())
  }

  useEffect(() => {
    const onOpen = () => { setOpen(true); setActiveIndex(0); requestAnimationFrame(() => input.current?.focus()) }
    const onKey = (event: KeyboardEvent) => {
      const mod = isMacOSPlatform() ? event.metaKey : event.ctrlKey
      if (mod && event.key.toLowerCase() === 'k' && !event.altKey) {
        event.preventDefault(); event.stopPropagation(); setOpen(true); setActiveIndex(0); requestAnimationFrame(() => input.current?.focus())
      } else if (open && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    }
    window.addEventListener('dbx:open-palette', onOpen)
    window.addEventListener('keydown', onKey, true)
    return () => { window.removeEventListener('dbx:open-palette', onOpen); window.removeEventListener('keydown', onKey, true) }
  }, [open])

  useEffect(() => setActiveIndex(index => Math.min(index, Math.max(0, filtered.length - 1))), [filtered.length])

  function activate(item: PaletteItem) {
    if (item.kind === 'tab' && item.tabId) activeTabId.value = item.tabId
    else if (item.kind === 'connection' && item.connId) {
      const conn = doc.value.connections.find(value => value.id === item.connId)
      if (conn?.driver === 'redis' || conn?.driver === 'mongodb') {
        const existing = tabs.value.find((tab): tab is Extract<TabState, { kind: 'nosql-console' }> => tab.kind === 'nosql-console' && tab.connId === item.connId)
        if (existing) activeTabId.value = existing.id
        else newNoSqlConsole(item.connId)
      } else selectConsoleForConnection(item.connId)
      activeActivity.value = 'database'
      sidebarExpanded.value = true
    } else if (item.kind === 'query' && item.connId && item.sql !== undefined) openHistoryQuery(item.connId, item.sql)
    else if (item.connId && item.key !== undefined && item.databaseIndex !== undefined) {
      openTab({ kind: 'redis-key', id: `redis-key-tab:${item.connId}:${item.databaseIndex}:${item.key}`, connId: item.connId, databaseIndex: item.databaseIndex, key: item.key, title: item.key })
    } else if (item.connId && item.database !== undefined && item.collection !== undefined) {
      openTab({ kind: 'mongo-collection', id: `mongo-tab:${item.connId}:${item.database}:${item.collection}`, connId: item.connId, database: item.database, collection: item.collection, title: item.collection })
    }
    else if ((item.kind === 'table' || item.kind === 'view') && item.connId && item.schema && item.name && item.objectKind) {
      if (item.objectKind === 'table') openTab({ kind: 'table', id: `table:${item.connId}:${item.schema}:${item.name}`, connId: item.connId, schema: item.schema, table: item.name, title: item.name })
      else openTab({ kind: 'ddl', id: `ddl:${item.connId}:${item.schema}:${item.name}:${item.objectKind}`, connId: item.connId, schema: item.schema, name: item.name, objectKind: item.objectKind, title: `DDL: ${item.name}` })
      activeActivity.value = 'database'
      sidebarExpanded.value = true
    } else if (item.kind === 'command') {
      if (item.command === 'new-console') {
        const connId = activeConnectionId() ?? doc.value.connections[0]?.id
        const conn = doc.value.connections.find(value => value.id === connId)
        if (connId && (conn?.driver === 'redis' || conn?.driver === 'mongodb')) {
          const existing = tabs.value.find((tab): tab is Extract<TabState, { kind: 'nosql-console' }> => tab.kind === 'nosql-console' && tab.connId === connId)
          if (existing) activeTabId.value = existing.id
          else newNoSqlConsole(connId)
        } else if (connId) newConsole(connId)
      } else if (item.command === 'add-connection') onAddConnection()
      else if (item.command === 'refresh') window.dispatchEvent(new Event('dbx:refresh-explorer'))
      else if (item.command === 'toggle-inspector') {
        const tab = activeTab()
        if (tab) { const key = inspectorKey(tab.id); setInspectorOpen(key, toggleInspector(inspectorOpenByTab.value, key)[key] ?? true) }
      } else if (item.command === 'run') {
        if (activeTab()?.kind === 'nosql-console') window.dispatchEvent(new Event('dbx:nosql-run'))
        else activeConsoleTools.value?.run()
      }
      else if (item.command === 'close-tab' && activeTabId.value) closeAndFocus(activeTabId.value)
    }
    close()
  }

  if (!open) return null
  return <div class="palette-backdrop" onMouseDown={event => { if (event.target === event.currentTarget) close() }}>
    <section class="command-palette" role="dialog" aria-modal="true" aria-label="Command palette">
      <label class="palette-search">{svg('search')}<input ref={input} aria-label="Search tabs, tables, and commands" value={query} onInput={event => { setQuery(event.currentTarget.value); setActiveIndex(0) }} onKeyDown={event => {
        if (event.key === 'ArrowDown') { event.preventDefault(); setActiveIndex(index => Math.min(filtered.length - 1, index + 1)) }
        else if (event.key === 'ArrowUp') { event.preventDefault(); setActiveIndex(index => Math.max(0, index - 1)) }
        else if (event.key === 'Enter' && filtered[activeIndex]) { event.preventDefault(); activate(filtered[activeIndex]!) }
      }} placeholder="Search tables, tabs, and commands…" /><kbd>ESC</kbd></label>
      <div class="palette-results" role="listbox" aria-label="Search results">
        {!filtered.length && <div class="palette-empty">No matching tabs, loaded objects, or commands.</div>}
        {filtered.map((item, index) => <button type="button" role="option" aria-selected={index === activeIndex} class={index === activeIndex ? 'selected' : ''} key={item.id} onMouseEnter={() => setActiveIndex(index)} onClick={() => activate(item)}>
          <span class={`palette-kind ${item.kind}`}>{item.kind === 'tab' ? 'TAB' : item.kind === 'command' ? 'CMD' : item.kind.toUpperCase()}</span><span class="palette-item-copy"><strong>{item.label}</strong><small>{item.detail}</small></span>{index === activeIndex && <span class="palette-enter">↵</span>}
        </button>)}
      </div>
      <footer><span>↑↓ Navigate</span><span>↵ Open</span><span>Esc Close</span></footer>
    </section>
  </div>
}

export function WorkspaceShell({ services, onAddConnection }: Props) {
  const syncError = docSyncError.value
  useEffect(() => {
    const isMacOS = isMacOSPlatform()
    const onKeyDown = (event: KeyboardEvent) => {
      const activeInnerTabId = tabs.value.some(tab => tab.id === activeTabId.value) ? activeTabId.value : null
      handleCloseTabShortcut(event, activeInnerTabId, closeTab, isMacOS)
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [])

  return <div class="app-shell ide-shell">
    <TopToolbar onAddConnection={onAddConnection} />
    {syncError && <div class="error-panel workspace-sync-error" role="alert"><p>{syncError}</p></div>}
    <div class="workspace-body">
      <ActivitySidebar services={services} onAddConnection={onAddConnection} />
      <EditorWorkspace onAddConnection={onAddConnection} services={services} />
      <InspectorPanel services={services} />
    </div>
    <StatusBar />
    <CommandPalette onAddConnection={onAddConnection} />
    <Dialogs />
  </div>
}
