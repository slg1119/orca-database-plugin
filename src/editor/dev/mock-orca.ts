import { parseOrcadb, serializeOrcadb, type OrcadbDoc } from '../../shared/orcadb.ts'
import { sampleConnections, fakeWorkerHandlers } from './fake-worker.ts'

// `?empty` shows the sidebar without a database file (dev only).
fakeWorkerHandlers.set('panel.workspace', () => new URLSearchParams(location.search).has('empty')
  ? { workspace: null, connections: [] }
  : { workspace: { name: 'commerce.orcadb' }, connections: sampleConnections })
fakeWorkerHandlers.set('panel.openWorkspace', () => null)

type TextContent = { kind: 'text'; text: string }
type MockContent = TextContent | { kind: 'bytes'; bytes: ArrayBuffer }
type SessionValue = { raw: string; parsed: OrcadbDoc | null; error: string | null }
type MockSessionOptions<T> = {
  decode?: (content: MockContent) => T
  encode?: (value: T) => MockContent
  merge?: (base: T, outside: T, mine: T) => T
}

const storage = new Map<string, unknown>()
const secrets = new Map<string, string>()
const frameListeners = new Map<string, Set<(payload: any) => void>>()
const workerListeners = new Map<string, Set<(payload: any) => void>>()
const storageListeners = new Set<(change: { key: string }) => void>()
let colorScheme: 'light' | 'dark' = new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light'
// `?bridge=http://127.0.0.1:47802` sends requests the fake worker lacks to a real worker (dev only).
const bridge = new URLSearchParams(location.search).get('bridge')
const bridgeConnections: typeof sampleConnections = bridge ? [
  { id: 'c-redis001', name: 'Redis · local', driver: 'redis', host: '127.0.0.1', port: 56379, redis: { databaseIndex: 0 } },
  { id: 'c-mongo001', name: 'MongoDB · local', driver: 'mongodb', host: '127.0.0.1', port: 57017 }
] : []
let documentText = serializeOrcadb({ format: 1, connections: [...sampleConnections, ...bridgeConnections] })
let replaceSessionDocument: ((text: string) => void) | null = null

const themeVariables: Record<'light' | 'dark', Record<string, string>> = {
  light: {
    '--orca-background': '#ffffff',
    '--orca-foreground': '#20242c',
    '--orca-card': '#ffffff',
    '--orca-popover': '#ffffff',
    '--orca-primary': '#315fcb',
    '--orca-primary-foreground': '#ffffff',
    '--orca-secondary': '#f0f2f5',
    '--orca-muted': '#f3f4f6',
    '--orca-muted-foreground': '#707789',
    '--orca-accent': '#edf0f6',
    '--orca-accent-foreground': '#20242c',
    '--orca-destructive': '#c63636',
    '--orca-border': '#d9dde5',
    '--orca-input': '#c5cad4',
    '--orca-ring': '#315fcb',
    '--orca-radius': '.625rem',
    '--orca-font-sans': '"Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    '--orca-font-mono': '"SF Mono", SFMono-Regular, ui-monospace, Menlo, monospace',
  },
  dark: {
    '--orca-background': '#10141c',
    '--orca-foreground': '#e6e8ed',
    '--orca-card': '#0b0e14',
    '--orca-popover': '#141821',
    '--orca-primary': '#e6b450',
    '--orca-primary-foreground': '#5d481c',
    '--orca-secondary': '#1f242e',
    '--orca-muted': '#10141c',
    '--orca-muted-foreground': '#a2a8b5',
    '--orca-accent': '#1e242f',
    '--orca-accent-foreground': '#e6e8ed',
    '--orca-destructive': '#ff6568',
    '--orca-border': '#1b1f29',
    '--orca-input': '#5a637833',
    '--orca-ring': '#e6b450',
    '--orca-radius': '.625rem',
    '--orca-font-sans': '"Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
    '--orca-font-mono': '"SF Mono", SFMono-Regular, ui-monospace, Menlo, monospace',
  },
}

function emit<T>(listeners: Map<string, Set<(payload: T) => void>>, name: string, payload: T) {
  for (const listener of listeners.get(name) ?? []) listener(payload)
}

function applyThemeColors() {
  const root = document.documentElement.style
  for (const [name, value] of Object.entries(themeVariables[colorScheme])) root.setProperty(name, value)
}

function toggleTheme() {
  colorScheme = colorScheme === 'light' ? 'dark' : 'light'
  document.documentElement.classList.toggle('light', colorScheme === 'light')
  document.documentElement.classList.toggle('dark', colorScheme === 'dark')
  applyThemeColors()
  emit(frameListeners, 'theme', { colorScheme })
  themeToggle.textContent = `Switch to ${colorScheme === 'light' ? 'dark' : 'light'} theme`
}

function decode(content: MockContent): SessionValue {
  if (content.kind !== 'text') return { raw: '', parsed: null, error: 'Expected a text document' }
  const parsed = parseOrcadb(content.text)
  return parsed.ok ? { raw: content.text, parsed: parsed.doc, error: null } : { raw: content.text, parsed: null, error: parsed.error }
}

function encode(value: SessionValue): TextContent {
  return { kind: 'text', text: value.parsed ? serializeOrcadb(value.parsed) : value.raw }
}

const api = {
  api: { major: 1, minor: 10 },
  locale: 'en',
  host: { has: () => true, call: async (name: string, input?: any) => {
    if (name === 'files.saveAs') return { status: 'saved' }
    if (name === 'notifications.show') return { delivered: true }
    return { ok: true, input }
  } },
  on(name: string, handler: (payload: any) => void) {
    const listeners = frameListeners.get(name) ?? new Set()
    listeners.add(handler); frameListeners.set(name, listeners)
    if (name === 'theme') queueMicrotask(() => handler({ colorScheme }))
    return { dispose: () => listeners.delete(handler) }
  },
  plugin: {
    async request(name: string, input?: any) {
      if (name === 'conn.test') {
        const connId = input?.conn?.id
        emit(workerListeners, 'conn.state', { connId, state: 'connecting' })
        const answer = await fakeWorkerHandlers.get(name)?.(input)
        emit(workerListeners, 'conn.state', { connId, state: 'connected' })
        return answer
      }
      const handler = fakeWorkerHandlers.get(name)
      if (!handler && bridge) {
        const reply = await (await fetch(`${bridge}/request`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, input }) })).json()
        if (!reply.ok) throw Object.assign(new Error(reply.error.message), { code: reply.error.code })
        return reply.result
      }
      if (!handler) throw Object.assign(new Error(`Unknown fake request: ${name}`), { code: 'unknown_method' })
      return await handler(input)
    },
    on(name: string, handler: (payload: any) => void) {
      const listeners = workerListeners.get(name) ?? new Set()
      listeners.add(handler); workerListeners.set(name, listeners)
      return { dispose: () => listeners.delete(handler) }
    }
  },
  storage: {
    async get(key: string) { return storage.get(key) ?? null },
    async set(key: string, value: unknown) { storage.set(key, value); for (const listener of storageListeners) listener({ key }) },
    async delete(key: string) { storage.delete(key); for (const listener of storageListeners) listener({ key }) },
    async keys() { return [...storage.keys()] },
    onDidChange(listener: (change: { key: string }) => void) { storageListeners.add(listener); return { dispose: () => storageListeners.delete(listener) } }
  },
  secrets: {
    async get(key: string) { return secrets.get(key) ?? null },
    async set(key: string, value: string) { secrets.set(key, value) },
    async delete(key: string) { secrets.delete(key) },
    async protection() { return { status: 'os-keyring' } }
  },
  files: { async saveAs() { return { status: 'saved' } } },
  document: {
    async session<T>(options: MockSessionOptions<T> = {}) {
      const decodeValue = options.decode ?? ((content: MockContent) => (content.kind === 'text' ? content.text : '') as T)
      const encodeValue = options.encode ?? ((value: T) => ({ kind: 'text', text: String(value) }) as TextContent)
      const replacers = new Set<(value: T) => void>()
      let value = decodeValue({ kind: 'text', text: documentText })
      replaceSessionDocument = text => {
        const outside = decodeValue({ kind: 'text', text })
        value = options.merge ? options.merge(value, outside, value) : outside
        for (const handler of replacers) handler(value)
        const content = encodeValue(value)
        documentText = content.kind === 'text' ? content.text : ''
      }
      const session = {
        get value() { return value },
        readOnly: false,
        change(next: T) { value = next; const content = encodeValue(next); documentText = content.kind === 'text' ? content.text : '' },
        onReplace(handler: (next: T) => void) { replacers.add(handler); return { dispose: () => replacers.delete(handler) } },
        async flush() {},
        dispose() {}
      }
      return session
    },
    async get() { return { version: 1, readOnly: false, content: { kind: 'text', text: documentText } } },
    onDidChange() { return { dispose() {} } },
    async applyEdit(edit: { content: MockContent }) { documentText = edit.content.kind === 'text' ? edit.content.text : ''; return null }
  }
}

const eventTarget = window as Window & { orca?: unknown; __dbExplorerMock?: { replaceDocument(text: string): void } }
eventTarget.orca = api
eventTarget.__dbExplorerMock = {
  replaceDocument(text: string) {
    if (replaceSessionDocument) replaceSessionDocument(text)
    else documentText = text
  }
}
document.documentElement.classList.add('light')
document.documentElement.classList.toggle('dark', colorScheme === 'dark')
document.documentElement.classList.toggle('light', colorScheme === 'light')
applyThemeColors()
const themeToggle = document.createElement('button')
themeToggle.id = 'dbx-dev-theme-toggle'
themeToggle.type = 'button'
themeToggle.textContent = `Switch to ${colorScheme === 'light' ? 'dark' : 'light'} theme`
themeToggle.title = 'Development preview theme toggle'
themeToggle.style.cssText = 'position:fixed;right:14px;bottom:34px;z-index:1000;min-height:28px;padding:4px 9px;border:1px solid var(--dbx-line);border-radius:6px;background:var(--dbx-surface);color:var(--dbx-fg);font:12px system-ui,sans-serif;cursor:pointer'
themeToggle.addEventListener('click', toggleTheme)
document.body.append(themeToggle)
window.addEventListener('dbx:fake-event', event => {
  const detail = (event as CustomEvent<{ name: string; payload: unknown }>).detail
  emit(workerListeners, detail.name, detail.payload)
})
window.addEventListener('keydown', event => {
  if (event.key.toLocaleLowerCase() !== 'd' || event.metaKey || event.ctrlKey || event.altKey) return
  const target = event.target
  if (target instanceof HTMLElement && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return
  toggleTheme()
})
