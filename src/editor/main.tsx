// Editor frame entry (spec §10). Starts the document session, then renders the app.
// Scaffold version: shows the connection count and that the worker answers; the real UI replaces <Boot>.
import { render } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import '../shared/protocol.ts'

function Boot({ text }: { text: string }) {
  const [worker, setWorker] = useState('…')
  useEffect(() => {
    orca.plugin
      .request('app.ping')
      .then((answer) => setWorker(`worker ${answer.version}`))
      .catch((error: unknown) => setWorker(`worker unavailable: ${String(error)}`))
  }, [])
  let count = '?'
  try {
    count = String((JSON.parse(text) as { connections?: unknown[] }).connections?.length ?? 0)
  } catch {
    count = 'invalid file'
  }
  return (
    <main class="boot">
      <h1>DB Explorer</h1>
      <p>Connections: {count}</p>
      <p>{worker}</p>
    </main>
  )
}

const root = document.getElementById('root')!
if (typeof orca?.document?.session === 'function') {
  orca.document.session().then((doc) => {
    render(<Boot text={doc.value} />, root)
    doc.onReplace((text) => render(<Boot text={text} />, root))
  })
} else {
  root.textContent = 'DB Explorer needs the Orca desktop app 1.4.248 or later.'
}
