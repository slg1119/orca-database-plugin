import { render } from 'preact'
import { App } from './app/App.tsx'
import { connectDocSession, decodeDoc, encodeDoc, mergeDoc, type DocSession, type DocValue } from './store/doc.ts'

const root = document.getElementById('root')!

function showMessage(title: string, detail?: string) {
  render(<main class="frame-message"><div class="brand-mark">DB</div><h1>{title}</h1>{detail && <p>{detail}</p>}</main>, root)
}

function setTheme(colorScheme: 'light' | 'dark') {
  document.documentElement.classList.remove('light', 'dark')
  document.documentElement.classList.add(colorScheme)
  document.documentElement.dataset.theme = colorScheme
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
    const colorScheme = document.documentElement.classList.contains('dark') ? 'dark' : 'light'
    setTheme(colorScheme)
    orca.on('theme', event => setTheme(event.colorScheme))
    render(<App />, root)
  }).catch(error => {
    showMessage('Could not open this database workspace', error instanceof Error ? error.message : String(error))
  })
}
