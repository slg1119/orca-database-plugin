import { useEffect, useState } from 'preact/hooks'
import type { ConnectionConfig } from '../../shared/model.ts'
import type { EditorServices } from '../services.ts'
import type { TabState } from '../store/tabs.ts'

export function DDLTab(props: { tab: Extract<TabState, { kind: 'ddl' }>; conn: ConnectionConfig; services: EditorServices }) {
  const { tab, conn, services } = props
  const [ddl, setDdl] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let alive = true
    setLoading(true)
    void services.withPassword(conn, () => services.request('meta.ddl', {
      conn, schema: tab.schema, name: tab.name, kind: tab.objectKind
    })).then(result => {
      if (alive) setDdl(result.ddl)
    }).catch(reason => {
      if (alive) setError(reason instanceof Error ? reason.message : String(reason))
    }).finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [conn.id, tab.schema, tab.name, tab.objectKind, attempt])

  return <section class="ddl-tab">
    <header class="view-toolbar"><div><p class="eyebrow">{tab.schema}</p><h1>{tab.name}</h1></div>
      <button type="button" disabled={loading || Boolean(error)} onClick={() => services.copyText(ddl) || services.notify('Copy failed', 'error')}>Copy DDL</button>
    </header>
    {loading && <p class="loading-line"><span class="spinner" /> Loading DDL…</p>}
    {error && <div class="error-panel"><p>{error}</p><button onClick={() => { setError(null); setAttempt(value => value + 1) }}>Retry</button></div>}
    {!loading && !error && <pre class="ddl-source"><code>{ddl}</code></pre>}
  </section>
}
