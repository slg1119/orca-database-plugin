import { useEffect, useState } from 'preact/hooks'
import { DEFAULT_PORTS, type ConnectionConfig, type DriverId, type LocalOverrides, type SchemaInfo } from '../../shared/model.ts'
import { newConnectionId } from '../../shared/orcadb.ts'
import { readOnlyDoc, updateDoc } from '../store/doc.ts'
import type { EditorServices } from '../services.ts'
import type { TabState } from '../store/tabs.ts'
import { openTab } from '../store/tabs.ts'
import { changeDriver, validateConnection } from './form-model.ts'
import { SchemaFilter } from './SchemaFilter.tsx'
import { sanitizeMongoUri } from '../../shared/nosql/mongodb-uri.ts'

const drivers: { id: DriverId; label: string }[] = [
  { id: 'postgres', label: 'PostgreSQL' }, { id: 'mysql', label: 'MySQL' }, { id: 'oracle', label: 'Oracle' },
  { id: 'sqlserver', label: 'SQL Server' }, { id: 'clickhouse', label: 'ClickHouse' }, { id: 'sqlite', label: 'SQLite' },
  { id: 'redis', label: 'Redis' }, { id: 'mongodb', label: 'MongoDB' }
]
const colors = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const

export function ConnectionForm(props: { tab: Extract<TabState, { kind: 'connection' }>; conn: ConnectionConfig; services: EditorServices }) {
  const { conn, services } = props
  const [local, setLocal] = useState<LocalOverrides>({})
  const [password, setPassword] = useState('')
  const [hasPassword, setHasPassword] = useState(false)
  const [sshPassword, setSshPassword] = useState('')
  const [keyPassphrase, setKeyPassphrase] = useState('')
  const [hasSshPassword, setHasSshPassword] = useState(false)
  const [hasSshPassphrase, setHasSshPassphrase] = useState(false)
  const [clearSshPassword, setClearSshPassword] = useState(false)
  const [clearSshPassphrase, setClearSshPassphrase] = useState(false)
  const [clearPassword, setClearPassword] = useState(false)
  const [protection, setProtection] = useState<'os-keyring' | 'unavailable'>('os-keyring')
  const [schemas, setSchemas] = useState<SchemaInfo[]>([])
  const [mongoUriDraft, setMongoUriDraft] = useState(conn.mongodb?.connectionString ?? '')
  const [testResult, setTestResult] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const errors = validateConnection(conn)
  const disabled = readOnlyDoc.value

  useEffect(() => {
    if (conn.driver === 'sqlite') {
      setLocal({})
      setPassword('')
      setClearPassword(false)
      setSshPassword('')
      setKeyPassphrase('')
      setHasPassword(false)
      setHasSshPassword(false)
      setHasSshPassphrase(false)
      return
    }
    let alive = true
    void services.request('conn.getLocal', { connId: conn.id }).then(result => {
      if (!alive) return
      setLocal(result.local ?? {})
      setHasPassword(result.hasPassword)
      setHasSshPassword(result.hasSshPassword)
      setHasSshPassphrase(result.hasSshPassphrase)
      setProtection(result.secretsProtection)
    }).catch(error => services.notify(`Could not load personal settings: ${String(error)}`, 'error'))
    return () => { alive = false }
  }, [conn.id, conn.driver])

  function updateShared(patch: Partial<ConnectionConfig>) {
    updateDoc(draft => ({ ...draft, connections: draft.connections.map(item => item.id === conn.id ? { ...item, ...patch } : item) }))
  }

  function replaceConnection(next: ConnectionConfig) {
    updateDoc(draft => ({ ...draft, connections: draft.connections.map(item => item.id === conn.id ? next : item) }))
  }

  function updateLocal(patch: Partial<LocalOverrides>) {
    setLocal(current => ({ ...current, ...patch }))
  }

  async function savePersonal(): Promise<void> {
    const secrets: { password?: string | null; sshPassword?: string | null; sshPassphrase?: string | null } = {}
    if (password) secrets.password = password
    else if (clearPassword) secrets.password = null
    if (sshPassword) secrets.sshPassword = sshPassword
    else if (clearSshPassword) secrets.sshPassword = null
    if (keyPassphrase) secrets.sshPassphrase = keyPassphrase
    else if (clearSshPassphrase) secrets.sshPassphrase = null
    if (protection === 'unavailable' && password) {
      await services.request('conn.setSessionPassword', { connId: conn.id, password, save: false })
      delete secrets.password
    }
    await services.request('conn.saveLocal', { connId: conn.id, local, secrets })
    setHasPassword(password ? protection === 'os-keyring' : clearPassword ? false : hasPassword)
    setHasSshPassword(sshPassword ? protection === 'os-keyring' : clearSshPassword ? false : hasSshPassword)
    setHasSshPassphrase(keyPassphrase ? protection === 'os-keyring' : clearSshPassphrase ? false : hasSshPassphrase)
    setPassword('')
    setClearPassword(false)
    setSshPassword('')
    setKeyPassphrase('')
    setClearSshPassword(false)
    setClearSshPassphrase(false)
  }

  async function testConnection() {
    if (Object.keys(errors).length) return
    setBusy(true)
    setTestResult(null)
    try {
      await services.request('conn.saveLocal', { connId: conn.id, local, secrets: {} })
      if (conn.driver !== 'sqlite' && password) await services.request('conn.setSessionPassword', { connId: conn.id, password, save: protection === 'os-keyring' })
      const result = await services.withPassword(conn, () => conn.driver === 'redis'
        ? services.request('redis.test', { conn })
        : conn.driver === 'mongodb'
          ? services.request('mongo.test', { conn })
          : services.request('conn.test', { conn }))
      setTestResult(`${result.serverVersion} · ${result.latencyMs} ms`)
      if (conn.driver !== 'redis' && conn.driver !== 'mongodb') {
        const schemaResult = await services.withPassword(conn, () => services.request('meta.schemas', { conn }))
        setSchemas(schemaResult.schemas)
      } else setSchemas([])
      services.notify('Connection test succeeded')
    } catch (error) {
      setTestResult(error instanceof Error ? error.message : String(error))
    } finally {
      setBusy(false)
    }
  }

  async function duplicate() {
    const copy: ConnectionConfig = { ...structuredClone(conn), id: newConnectionId(), name: `${conn.name} copy` }
    updateDoc(draft => ({ ...draft, connections: [...draft.connections, copy] }))
    openTab({ kind: 'connection', id: `connection:${copy.id}`, connId: copy.id, title: `Connection: ${copy.name}` })
    services.notify('Connection duplicated. Personal settings and secrets were not copied.')
  }

  return <section class="connection-form" aria-labelledby="connection-title">
    <header class="form-heading">
      <div><p class="eyebrow">CONNECTION</p><h1 id="connection-title">{conn.name || 'New connection'}</h1></div>
      <button type="button" onClick={() => void duplicate()} disabled={disabled}>Duplicate</button>
    </header>
    <form onSubmit={event => event.preventDefault()}>
      <section class="form-section" aria-labelledby="shared-settings-title">
        <h2 id="shared-settings-title">Shared — saved in this .orcadb file</h2>
        <div class="form-grid">
          <label>Name<input value={conn.name} disabled={disabled} onInput={event => updateShared({ name: value(event) })} />{errors.name && <small class="field-error">{errors.name}</small>}</label>
          <label>Driver<select value={conn.driver} disabled={disabled} onChange={event => replaceConnection(changeDriver(conn, value(event) as DriverId))}>
            {drivers.map(driver => <option value={driver.id} key={driver.id}>{driver.label}</option>)}
          </select></label>
          {conn.driver === 'sqlite' ? <label>Database file<input value={conn.file ?? ''} disabled={disabled} placeholder="./data.sqlite or :memory:" onInput={event => updateShared({ file: value(event) })} />{errors.database && <small class="field-error">{errors.database}</small>}</label> : <>
            <label>Host<input value={conn.host ?? ''} disabled={disabled} onInput={event => updateShared({ host: value(event) })} />{errors.host && <small class="field-error">{errors.host}</small>}</label>
            <label>Port<input type="number" min="1" max="65535" value={conn.port ?? ''} disabled={disabled} onInput={event => updateShared({ port: Number(value(event)) })} />{errors.port && <small class="field-error">{errors.port}</small>}</label>
            {conn.driver !== 'redis' && <label>{conn.driver === 'oracle' ? 'Service name' : 'Database'}<input value={conn.database ?? ''} disabled={disabled} onInput={event => updateShared({ database: value(event) || undefined })} />{errors.database && <small class="field-error">{errors.database}</small>}</label>}
            {conn.driver === 'redis' && <label>Redis database index<input type="number" min="0" max="15" value={conn.redis?.databaseIndex ?? 0} disabled={disabled} onInput={event => updateShared({ redis: { ...conn.redis, databaseIndex: Number(value(event)) } })} />{errors.database && <small class="field-error">{errors.database}</small>}</label>}
          </>}
          {conn.driver === 'oracle' && <>
            <label>Connect string<input value={conn.connectString ?? ''} disabled={disabled} placeholder="host:port/service" onInput={event => updateShared({ connectString: value(event) || undefined })} /></label>
            <label class="check-label"><input type="checkbox" checked={Boolean(conn.oracle?.sid)} disabled={disabled} onChange={event => updateShared({ oracle: { ...conn.oracle, sid: checked(event) } })} /> Treat service as SID</label>
          </>}
          {conn.driver === 'mongodb' && <>
            <label class="form-grid-wide">Connection string<input value={mongoUriDraft} disabled={disabled} placeholder="mongodb://host:27017/db or mongodb+srv://cluster.example/db" onInput={event => {
              const raw = value(event)
              setMongoUriDraft(raw)
              if (!raw.trim()) { updateShared({ mongodb: { ...conn.mongodb, connectionString: undefined } }); return }
              try {
                const parsed = sanitizeMongoUri(raw)
                updateShared({ mongodb: { ...conn.mongodb, connectionString: parsed.connectionString } })
                if (parsed.username) updateLocal({ user: parsed.username })
                if (parsed.password) setPassword(parsed.password)
              } catch { /* Keep an invalid draft in the field without saving it to the workspace. */ }
            }} />{errors.connectionString && <small class="field-error">{errors.connectionString}</small>}</label>
            <label>Authentication source<input value={conn.mongodb?.authSource ?? ''} disabled={disabled} placeholder="admin" onInput={event => updateShared({ mongodb: { ...conn.mongodb, authSource: value(event) || undefined } })} /></label>
          </>}
          <label>Color<select value={conn.color ?? ''} disabled={disabled} onChange={event => updateShared({ color: (value(event) || null) as ConnectionConfig['color'] })}>
            <option value="">None</option>{colors.map(color => <option value={color} key={color}>{color}</option>)}
          </select></label>
          <label class="check-label"><input type="checkbox" checked={Boolean(conn.readOnly)} disabled={disabled} onChange={event => updateShared({ readOnly: checked(event) })} /> Read only</label>
          {conn.driver !== 'sqlite' && <>
            <label>TLS mode<select value={conn.tls?.mode ?? 'disable'} disabled={disabled} onChange={event => updateShared({ tls: { mode: value(event) as NonNullable<ConnectionConfig['tls']>['mode'] } })}>
              {['disable', 'require', 'verify-ca', 'verify-full'].map(mode => <option key={mode}>{mode}</option>)}
            </select></label>
            <label class="check-label"><input type="checkbox" checked={conn.ssh !== undefined} disabled={disabled} onChange={event => updateShared({ ssh: checked(event) ? { host: '', port: 22 } : undefined })} /> Use SSH tunnel</label>
          </>}
          {conn.driver !== 'sqlite' && conn.ssh && <>
            <label>SSH host<input value={conn.ssh.host} disabled={disabled} onInput={event => updateShared({ ssh: { ...conn.ssh!, host: value(event) } })} />{errors.sshHost && <small class="field-error">{errors.sshHost}</small>}</label>
            <label>SSH port<input type="number" min="1" max="65535" value={conn.ssh.port} disabled={disabled} onInput={event => updateShared({ ssh: { ...conn.ssh!, port: Number(value(event)) } })} />{errors.sshPort && <small class="field-error">{errors.sshPort}</small>}</label>
          </>}
        </div>
      </section>
      {conn.driver === 'sqlite' && <div class="form-actions">
        <button class="primary" type="button" disabled={busy || Object.keys(errors).length > 0} onClick={() => void testConnection()}>{busy ? 'Testing…' : 'Test connection'}</button>
        <span class="test-result" role="status">{testResult}</span>
      </div>}
      {conn.driver !== 'sqlite' && <section class="form-section" aria-labelledby="personal-settings-title">
        <h2 id="personal-settings-title">Personal — only on this machine</h2>
        <div class="form-grid">
          <label>Database user<input autoComplete="username" value={local.user ?? ''} onInput={event => updateLocal({ user: value(event) })} /></label>
          <label>Password<input type="password" autoComplete="new-password" value={password} placeholder={hasPassword && !clearPassword ? 'Saved in keychain' : ''} onInput={event => setPassword(value(event))} /></label>
          {hasPassword && !clearPassword && <button type="button" class="text-button" onClick={() => { setClearPassword(true); setPassword('') }}>Clear saved password</button>}
          <label>CA certificate path<input value={local.tls?.caFile ?? ''} onInput={event => updateLocal({ tls: { ...local.tls, caFile: value(event) || null } })} /></label>
          {conn.driver === 'oracle' && <label>Wallet directory<input value={local.tls?.walletDir ?? ''} onInput={event => updateLocal({ tls: { ...local.tls, walletDir: value(event) || null } })} /></label>}
          {conn.ssh && <>
            <label>SSH user<input value={local.ssh?.user ?? ''} onInput={event => updateLocal({ ssh: { ...local.ssh, user: value(event) } })} /></label>
            <label>SSH authentication<select value={local.ssh?.auth ?? 'agent'} onChange={event => updateLocal({ ssh: { ...local.ssh, auth: value(event) as NonNullable<LocalOverrides['ssh']>['auth'] } })}>
              <option value="agent">SSH agent</option><option value="key">Private key</option><option value="password">Password</option>
            </select></label>
            {local.ssh?.auth === 'key' && <>
              <label>Private key path<input value={local.ssh.keyFile ?? ''} onInput={event => updateLocal({ ssh: { ...local.ssh, keyFile: value(event) || null } })} /></label>
              <label>Key passphrase<input type="password" value={keyPassphrase} placeholder={hasSshPassphrase && !clearSshPassphrase ? 'Saved in keychain' : ''} onInput={event => setKeyPassphrase(value(event))} /></label>
              {hasSshPassphrase && !clearSshPassphrase && <button type="button" class="text-button" onClick={() => setClearSshPassphrase(true)}>Clear saved passphrase</button>}
            </>}
            {local.ssh?.auth === 'password' && <>
              <label>SSH password<input type="password" value={sshPassword} placeholder={hasSshPassword && !clearSshPassword ? 'Saved in keychain' : ''} onInput={event => setSshPassword(value(event))} /></label>
              {hasSshPassword && !clearSshPassword && <button type="button" class="text-button" onClick={() => setClearSshPassword(true)}>Clear saved SSH password</button>}
            </>}
          </>}
        </div>
        {protection === 'unavailable' && <p class="callout warning">OS keychain protection is unavailable. Passwords can be kept in worker memory only and will be lost when it restarts.</p>}
        <div class="form-actions">
          <button class="primary" type="button" disabled={busy || Object.keys(errors).length > 0} onClick={() => void testConnection()}>{busy ? 'Testing…' : 'Test connection'}</button>
          <button type="button" disabled={busy} onClick={() => void savePersonal().then(() => services.notify('Personal settings saved')).catch(error => services.notify(String(error), 'error'))}>Save personal settings</button>
          <span class="test-result" role="status">{testResult}</span>
        </div>
      </section>}
    </form>
    {schemas.length > 0 && conn.driver !== 'redis' && conn.driver !== 'mongodb' && <SchemaFilter schemas={schemas} selected={conn.schemas} disabled={disabled} onChange={schemas => updateShared({ schemas })} />}
    <p class="muted small">Shared settings are stored in this .orcadb file. Personal settings are stored locally.</p>
  </section>
}

export function makeConnection(name = 'New connection'): ConnectionConfig {
  return { id: newConnectionId(), name, driver: 'postgres', host: 'localhost', port: DEFAULT_PORTS.postgres, database: 'postgres', readOnly: false, tls: { mode: 'disable' } }
}

function value(event: Event): string { return (event.currentTarget as HTMLInputElement | HTMLSelectElement).value }
function checked(event: Event): boolean { return (event.currentTarget as HTMLInputElement).checked }
