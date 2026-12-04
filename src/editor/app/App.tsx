import { useEffect } from 'preact/hooks'
import { doc, docError, readOnlyDoc, updateDoc } from '../store/doc.ts'
import { openTab, restoreTabs } from '../store/tabs.ts'
import { makeConnection } from '../connection/ConnectionForm.tsx'
import { services } from './services.ts'
import { WorkspaceShell } from '../shell/WorkspaceShell.tsx'

export function App() {
  const invalidDocument = docError.value

  useEffect(() => { void restoreTabs() }, [])

  function addConnection() {
    if (readOnlyDoc.value) return
    const conn = makeConnection()
    updateDoc(draft => ({ ...draft, connections: [...draft.connections, conn] }))
    openTab({ kind: 'connection', id: `connection:${conn.id}`, connId: conn.id, title: `Connection: ${conn.name}` })
  }

  if (invalidDocument) return <main class="document-error">
    <div class="error-mark">!</div><p class="eyebrow">INVALID .ORCADB FILE</p>
    <h1>Open this file in the text editor to fix it</h1>
    <p>The document was left untouched. Reopen the file with the text editor, correct the error, then return here.</p>
    <pre>{invalidDocument}</pre>
  </main>

  return <WorkspaceShell services={services} onAddConnection={addConnection} />
}
