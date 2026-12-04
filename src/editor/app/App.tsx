import { useEffect } from 'preact/hooks'
import { doc, docError, readOnlyDoc, updateDoc } from '../store/doc.ts'
import { activeTabId, closeTab, openTab, restoreTabs, tabs, type TabState } from '../store/tabs.ts'
import { makeConnection } from '../connection/ConnectionForm.tsx'
import { Explorer } from '../explorer/Explorer.tsx'
import { Dialogs } from '../dialogs/Dialogs.tsx'
import { services } from './services.ts'
import { tabViews } from './registry.tsx'

export function App() {
  const connections = doc.value.connections

  useEffect(() => { void restoreTabs() }, [])

  function addConnection() {
    if (readOnlyDoc.value) return
    const conn = makeConnection()
    updateDoc(draft => ({ ...draft, connections: [...draft.connections, conn] }))
    openTab({ kind: 'connection', id: `connection:${conn.id}`, connId: conn.id, title: `Connection: ${conn.name}` })
  }

  function renderTab(tab: TabState) {
    if (tab.kind === 'connection' && !tab.connId) {
      return <div class="empty-view"><h1>New connection</h1><button class="primary" onClick={addConnection}>Create connection</button></div>
    }
    const conn = connections.find(item => item.id === tab.connId)
    if (!conn) return <div class="empty-view"><h1>Connection unavailable</h1><p>This tab belongs to a connection that no longer exists.</p></div>
    const View = tabViews[tab.kind]
    return View ? <View tab={tab} conn={conn} services={services} /> : null
  }

  if (docError.value) return <main class="document-error">
    <div class="error-mark">!</div><p class="eyebrow">INVALID .ORCADB FILE</p>
    <h1>Open this file in the text editor to fix it</h1>
    <p>The document was left untouched. Reopen the file with the text editor, correct the error, then return here.</p>
    <pre>{docError.value}</pre>
  </main>

  const active = tabs.value.find(tab => tab.id === activeTabId.value)
  return <div class="app-shell">
    <header class="app-header">
      <div class="brand-mark">DB</div><div class="brand-title"><strong>DB Explorer</strong><span>{connections.length} {connections.length === 1 ? 'connection' : 'connections'}</span></div>
      {readOnlyDoc.value && <span class="readonly-banner">Document is read only</span>}
      <button type="button" class="header-add" disabled={readOnlyDoc.value} onClick={addConnection}>＋ Add connection</button>
    </header>
    {connections.length === 0 ? <main class="welcome-state">
      <div class="welcome-art"><span>⌘</span><i>▧</i></div>
      <p class="eyebrow">A DATABASE WORKSPACE</p><h1>Bring your databases together.</h1>
      <p>Add a PostgreSQL, MySQL, or Oracle connection to browse schemas, tables, and database objects.</p>
      <button class="primary large" onClick={addConnection} disabled={readOnlyDoc.value}>Add connection</button>
    </main> : <div class="workspace-layout">
      <Explorer services={services} onAddConnection={addConnection} />
      <div class="editor-workspace">
        <div class="tab-strip" role="tablist" aria-label="Open database views">
          <div class="tab-list-scroll">
            {tabs.value.map(tab => <div class={`tab-chip ${activeTabId.value === tab.id ? 'active' : ''}`} key={tab.id} role="presentation" onAuxClick={event => { if (event.button === 1) closeTab(tab.id) }}>
              <button type="button" role="tab" aria-selected={activeTabId.value === tab.id} onClick={() => { activeTabId.value = tab.id }} title={tab.title}>
                <span class="tab-kind">{tab.kind === 'console' ? '›_' : tab.kind === 'table' ? '▦' : tab.kind === 'ddl' ? '{ }' : '⚙'}</span>{tab.title}
              </button>
              <button class="tab-close" type="button" aria-label={`Close ${tab.title}`} onClick={() => closeTab(tab.id)}>×</button>
            </div>)}
          </div>
          {connections.length > 0 && <button class="icon-button tab-add" type="button" aria-label="Add connection" title="Add connection" onClick={addConnection} disabled={readOnlyDoc.value}>＋</button>}
        </div>
        <main class="tab-content">
          {active ? renderTab(active) : <div class="empty-view"><div class="empty-glyph">◈</div><h1>Choose a database object</h1><p>Open a table, view its DDL, or start a console from the explorer.</p><button type="button" onClick={() => addConnection()} disabled={readOnlyDoc.value}>Add another connection</button></div>}
        </main>
      </div>
    </div>}
    <Dialogs />
  </div>
}
