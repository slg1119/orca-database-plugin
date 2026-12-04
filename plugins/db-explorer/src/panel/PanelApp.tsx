import { useCallback, useEffect, useMemo, useState } from 'preact/hooks'
import type { JSX, TargetedEvent } from 'preact'
import type { ConnectionConfig } from '../shared/model.ts'
import { parseAppError } from '../shared/protocol.ts'
import type { EditorServices, ConfirmFn, NotifyFn, WithPasswordFn } from '../editor/services.ts'
import { request, onEvent } from '../editor/rpc.ts'
import { copyText } from '../editor/clipboard.ts'
import { runWithPassword } from '../editor/dialogs/with-password.ts'
import type { AskPassword, PasswordAnswer, SetPassword } from '../editor/dialogs/with-password.ts'
import { QuickQuery } from './QuickQuery.tsx'

type PanelDialog =
  | { kind: 'confirm'; options: Parameters<ConfirmFn>[0]; resolve(value: boolean): void }
  | { kind: 'password'; connName: string; reason: 'needs_password' | 'auth_failed'; canSave: boolean; resolve(value: PasswordAnswer): void }
  | null
type Toast = { id: number; message: string; kind: 'info' | 'error' }
type StoredSelection = { scope: string; id: string | null; ready: boolean }

function selectionStorageKey(workspaceName: string, connections: ConnectionConfig[]): string {
  const input = `${workspaceName}\u0000${connections.map(connection => connection.id).sort().join('\u0000')}`
  let hash = 0x811c9dc5
  for (let index = 0; index < input.length; index++) {
    hash = Math.imul(hash ^ input.charCodeAt(index), 0x01000193)
  }
  return `panel:selected:${workspaceName}:${(hash >>> 0).toString(16).padStart(8, '0')}`
}

function driverName(driver: ConnectionConfig['driver']): string {
  return driver === 'postgres' ? 'PostgreSQL' : driver === 'mysql' ? 'MySQL'
    : driver === 'oracle' ? 'Oracle' : driver === 'sqlite' ? 'SQLite' : driver === 'sqlserver' ? 'SQL Server' : 'ClickHouse'
}

export function PanelApp(): JSX.Element {
  const [workspace, setWorkspace] = useState<{ name: string } | null>(null)
  const [connections, setConnections] = useState<ConnectionConfig[]>([])
  const [workspaceError, setWorkspaceError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [selection, setSelection] = useState<StoredSelection>({ scope: '', id: null, ready: false })
  const [dialog, setDialog] = useState<PanelDialog>(null)
  const [password, setPassword] = useState('')
  const [savePassword, setSavePassword] = useState(true)
  const [toasts, setToasts] = useState<Toast[]>([])
  const nextToastId = useMemo(() => ({ value: 1 }), [])

  const notify = useCallback<NotifyFn>((message, kind = 'info') => {
    const id = nextToastId.value++
    setToasts(current => [...current, { id, message, kind }])
    window.setTimeout(() => setToasts(current => current.filter(toast => toast.id !== id)), 3500)
  }, [nextToastId])

  const confirm = useCallback<ConfirmFn>(options => new Promise(resolve => {
    setDialog({ kind: 'confirm', options, resolve })
  }), [])

  const askPassword = useCallback<AskPassword>(async (conn, reason) => {
    let canSave = false
    try {
      const local = await request('conn.getLocal', { connId: conn.id })
      canSave = local.secretsProtection === 'os-keyring'
    } catch {
      canSave = false
    }
    return new Promise(resolve => setDialog({ kind: 'password', connName: conn.name, reason, canSave, resolve }))
  }, [])

  const setSessionPassword = useCallback<SetPassword>(async (conn, value, save) => {
    await request('conn.setSessionPassword', { connId: conn.id, password: value, save })
  }, [])

  const withPassword = useCallback<WithPasswordFn>(
    (conn, run) => runWithPassword(conn, run, askPassword, setSessionPassword),
    [askPassword, setSessionPassword]
  )

  const services = useMemo<EditorServices>(() => ({
    request,
    onEvent,
    notify,
    confirm,
    saveAs: options => orca.files
      ? orca.files.saveAs({ suggestedName: options.suggestedName, mimeType: options.mimeType, data: options.data })
      : Promise.resolve({ status: 'cancelled' }),
    withPassword,
    copyText
  }), [notify, confirm, withPassword])

  const refresh = useCallback(async () => {
    setRefreshing(true)
    try {
      const answer = await services.request('panel.workspace', {})
      setWorkspace(answer.workspace)
      setConnections(answer.connections)
      setWorkspaceError(answer.error ?? '')
    } catch (error) {
      setWorkspace(null)
      setConnections([])
      setWorkspaceError(parseAppError(error).message)
    } finally {
      setRefreshing(false)
    }
  }, [services])

  useEffect(() => {
    void refresh()
    return services.onEvent('panel.workspaceChanged', () => { void refresh() })
  }, [refresh, services])

  const scope = workspace ? selectionStorageKey(workspace.name, connections) : ''
  useEffect(() => {
    let current = true
    setSelection({ scope, id: null, ready: false })
    if (!scope || connections.length === 0) {
      setSelection({ scope, id: null, ready: true })
      return () => { current = false }
    }
    void orca.storage.get(scope).then(value => {
      if (!current) return
      const selected = typeof value === 'string' && connections.some(connection => connection.id === value)
        ? value
        : connections[0]?.id ?? null
      setSelection({ scope, id: selected, ready: true })
    }).catch(error => {
      if (!current) return
      setSelection({ scope, id: connections[0]?.id ?? null, ready: true })
      notify(`Could not restore the panel connection: ${parseAppError(error).message}`, 'error')
    })
    return () => { current = false }
  }, [scope, connections, notify])

  useEffect(() => {
    if (!scope || selection.scope !== scope || !selection.ready || !selection.id) return
    if (!connections.some(connection => connection.id === selection.id)) return
    void orca.storage.set(scope, selection.id).catch(error => {
      notify(`Could not save the panel connection: ${parseAppError(error).message}`, 'error')
    })
  }, [scope, selection, connections, notify])

  const activeId = selection.scope === scope && selection.ready ? selection.id : null
  const activeConnection = connections.find(connection => connection.id === activeId) ?? null

  const openWorkspace = async () => {
    try {
      await services.request('panel.openWorkspace', {})
    } catch (error) {
      notify(`Could not open the last database workspace: ${parseAppError(error).message}`, 'error')
    }
  }

  const dismissDialog = () => {
    if (dialog?.kind === 'confirm') dialog.resolve(false)
    if (dialog?.kind === 'password') dialog.resolve(null)
    setDialog(null)
    setPassword('')
    setSavePassword(true)
  }

  const submitPassword = (event: TargetedEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (dialog?.kind !== 'password') return
    dialog.resolve(password ? { password, save: dialog.canSave && savePassword } : null)
    setDialog(null)
    setPassword('')
    setSavePassword(true)
  }

  return <div class="dbx-panel">
    <header class="dbx-panel-header">
      <div class="dbx-panel-heading">
        <strong>DB Explorer</strong>
        <span class="dbx-panel-workspace-name" title={workspace?.name ?? 'No database file'}>
          {workspace?.name ?? 'No database file'}
        </span>
      </div>
      <div class="dbx-panel-header-actions">
        <button type="button" class="icon-button" aria-label="Refresh workspace" title="Refresh workspace" disabled={refreshing} onClick={() => void refresh()}>
          {refreshing ? '…' : '↻'}
        </button>
        {workspace && <button type="button" title="Open this database file in a tab" onClick={() => void openWorkspace()}>Open in tab</button>}
      </div>
    </header>
    {workspaceError && <div class="dbx-panel-workspace-error" role="alert">{workspaceError}</div>}

    {connections.length > 0 ? <nav class="dbx-panel-connections" aria-label="Database connections">
      {connections.map(connection => <button
        type="button"
        key={connection.id}
        class="dbx-panel-connection"
        aria-pressed={activeId === connection.id}
        onClick={() => setSelection({ scope, id: connection.id, ready: true })}
      >
        <span class={`connection-dot ${connection.color ?? ''}`} aria-hidden="true" />
        <span class="dbx-panel-connection-name">{connection.name}</span>
        <span class="dbx-panel-driver">{driverName(connection.driver)}</span>
        {connection.readOnly && <span class="dbx-readonly-badge">Read only</span>}
      </button>)}
    </nav> : <div class="dbx-panel-empty">
      <p>{workspace ? 'This database file has no connections yet.' : 'This workspace has no database file yet.'}</p>
      <button type="button" class="primary" onClick={() => void openWorkspace()}>
        {workspace ? 'Add a connection' : 'Create database.orcadb'}
      </button>
    </div>}

    {activeConnection && <QuickQuery key={`${scope}:${activeConnection.id}`} conn={activeConnection} services={services} />}

    {dialog?.kind === 'confirm' && <div class="modal-backdrop" role="presentation" onClick={event => {
      if (event.target === event.currentTarget) dismissDialog()
    }}>
      <section class="modal" role="alertdialog" aria-modal="true" aria-labelledby="dbx-panel-confirm-title">
        <h2 id="dbx-panel-confirm-title">{dialog.options.title}</h2>
        <p>{dialog.options.message}</p>
        <div class="modal-actions">
          <button type="button" onClick={dismissDialog}>Cancel</button>
          <button type="button" class={dialog.options.danger ? 'danger' : 'primary'} onClick={() => {
            dialog.resolve(true)
            setDialog(null)
          }}>{dialog.options.confirmLabel}</button>
        </div>
      </section>
    </div>}

    {dialog?.kind === 'password' && <div class="modal-backdrop" role="presentation" onClick={event => {
      if (event.target === event.currentTarget) dismissDialog()
    }}>
      <section class="modal" role="dialog" aria-modal="true" aria-labelledby="dbx-panel-password-title">
        <form onSubmit={submitPassword}>
          <h2 id="dbx-panel-password-title">Password for {dialog.connName}</h2>
          <p>{dialog.reason === 'auth_failed' ? 'Authentication failed. Try another password.' : 'This connection needs a password.'}</p>
          <label>Password<input autoFocus type="password" value={password} onInput={event => setPassword(event.currentTarget.value)} /></label>
          {dialog.canSave
            ? <label class="check-label"><input type="checkbox" checked={savePassword} onChange={event => setSavePassword(event.currentTarget.checked)} /> Save in keychain</label>
            : <p class="callout warning">Keychain protection is unavailable. This password will stay in worker memory only.</p>}
          <div class="modal-actions">
            <button type="button" onClick={dismissDialog}>Cancel</button>
            <button type="submit" class="primary" disabled={!password}>Continue</button>
          </div>
        </form>
      </section>
    </div>}

    {toasts.length > 0 && <div class="dbx-panel-toasts" aria-live="polite" aria-relevant="additions">
      {toasts.map(toast => <div class={`dbx-panel-toast ${toast.kind}`} key={toast.id} role={toast.kind === 'error' ? 'alert' : 'status'}>{toast.message}</div>)}
    </div>}
  </div>
}
