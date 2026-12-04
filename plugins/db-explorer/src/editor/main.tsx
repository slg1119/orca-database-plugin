import { render } from 'preact'
import { App } from './app/App.tsx'
import { connectDocSession, decodeDoc, encodeDoc, mergeDoc, type DocSession, type DocValue } from './store/doc.ts'
import { watchWorkspaceNoteEvents } from './workspace-note.ts'

const root = document.getElementById('root')!

function showMessage(title: string, detail?: string) {
  render(<main class="frame-message"><div class="brand-mark">DB</div><h1>{title}</h1>{detail && <p>{detail}</p>}</main>, root)
}

function setTheme(colorScheme: 'light' | 'dark') {
  document.documentElement.classList.remove('light', 'dark')
  document.documentElement.classList.add(colorScheme)
  document.documentElement.dataset.theme = colorScheme
}

function noteOpenedWorkspace(): void {
  void (async () => {
    const loaded = await orca.document!.get()
    if (loaded.content.kind !== 'text') throw new Error('Database workspace must be a text document')
    const bytes = new TextEncoder().encode(loaded.content.text)
    const digest = await crypto.subtle.digest('SHA-256', bytes)
    const sha256 = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('')
    let workspaceId: string | undefined
    if (orca.host.has('workspace.readContext')) {
      try {
        workspaceId = (await orca.host.call('workspace.readContext', {}))?.workspaceId
      } catch (error) {
        console.warn('Could not read the focused workspace', error)
      }
    }
    await orca.plugin.request('workspace.noteOpened', {
      ...(workspaceId ? { workspaceId } : {}),
      sha256,
      size: bytes.byteLength
    })
  })().catch(error => console.warn('Could not note the opened database workspace', error))
}

if (typeof orca?.document?.session !== 'function') {
  showMessage('DB Explorer needs the Orca desktop app', 'Open a .orcadb file in Orca 1.4.248 or later.')
} else {
  showMessage('Opening database workspace…')
  void orca.document.session<DocValue>({
    decode: decodeDoc,
    encode: encodeDoc,
    merge: mergeDoc
  }).then(session => {
    connectDocSession(session as DocSession)
    watchWorkspaceNoteEvents(noteOpenedWorkspace, document, window)
    const colorScheme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
    setTheme(colorScheme)
    orca.on('theme', event => setTheme(event.colorScheme))
    render(<App />, root)
  }).catch(error => {
    showMessage('Could not open this database workspace', error instanceof Error ? error.message : String(error))
  })
}
