import { useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { JSX } from 'preact'
import type { ConnectionConfig } from '../../shared/model.ts'
import type { NoSqlGridAnswer } from '../../shared/protocol.ts'
import { parseAppError } from '../../shared/protocol.ts'
import { displayCell } from '../../shared/format.ts'
import type { EditorServices } from '../services.ts'
import { Grid } from '../grid/Grid.tsx'
import type { GridFilterState, GridPage, GridSortState, GridSource } from '../grid/types.ts'
import type { GridInspectorSelection } from '../shell/state.ts'
import { activeResultStatus, mergeConnectionHistory, noSqlHistoryInsertRequest, queryHistoryByConnection } from '../shell/state.ts'
import { appendHistory, type QueryHistoryEntry } from './logic.ts'

type Props = {
  tabId: string
  consoleId: string
  conn: ConnectionConfig
  isActive: boolean
  services: EditorServices
  onSelectionChange(selection: Omit<GridInspectorSelection, 'tabId'>): void
}
function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value
}

export function NoSqlConsoleTab(props: Props): JSX.Element {
  const { conn, services } = props
  const redis = conn.driver === 'redis'
  const title = redis ? 'Redis command' : 'Mongo statement'
  const history = (queryHistoryByConnection.value[conn.id] ?? []).filter(entry => entry.driver === conn.driver)
  const [statement, setStatement] = useState('')
  const [answer, setAnswer] = useState<NoSqlGridAnswer | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyIndex, setHistoryIndex] = useState(-1)
  const [elapsedMs, setElapsedMs] = useState<number | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const [database, setDatabase] = useState(conn.database ?? '')
  const [databases, setDatabases] = useState<string[]>([])

  useEffect(() => {
    if (redis) return
    let live = true
    services.withPassword(conn, () => services.request('mongo.databases', { conn }))
      .then(result => {
        if (!live) return
        const names = result.databases
        setDatabases(names)
        // Without a default database, start on the first user database rather than MongoDB's `test`.
        setDatabase(current => current || names.find(name => !['admin', 'config', 'local'].includes(name)) || names[0] || '')
      })
      .catch(() => {})
    return () => { live = false }
  }, [conn.id, redis])

  const source: GridSource = useMemo(() => ({
    columns: answer?.columns ?? [],
    async load(offset: number, limit: number): Promise<GridPage> {
      const rows = answer?.rows ?? []
      return { rows: rows.slice(offset, offset + limit), total: rows.length, hasMore: offset + limit < rows.length }
    },
    async cell(row: number, col: number): Promise<{ value: string | null; kind: 'text' | 'hex' }> {
      const value = answer?.rows[row]?.[col] ?? null
      return { value: value === null ? null : displayCell(value), kind: 'text' }
    }
  }), [answer])

  const [sort, setSort] = useState<GridSortState>([])
  const [filter, setFilter] = useState<GridFilterState>({ columns: {}, search: '' })

  useEffect(() => {
    if (!props.isActive) return
    activeResultStatus.value = { tabId: props.tabId, rowCount: answer?.rows.length ?? null, elapsedMs }
  }, [props.isActive, props.tabId, answer, elapsedMs])

  const pending = noSqlHistoryInsertRequest.value
  useEffect(() => {
    if (!pending || pending.consoleId !== props.consoleId) return
    setStatement(pending.statement)
    input.current?.focus()
    if (noSqlHistoryInsertRequest.value?.nonce === pending.nonce) noSqlHistoryInsertRequest.value = null
  }, [pending?.nonce, props.consoleId])

  async function execute(confirmed: boolean): Promise<NoSqlGridAnswer> {
    return services.withPassword(conn, () => redis
      ? services.request('redis.command', { conn, command: statement, confirmed })
      : services.request('mongo.console', { conn, statement, confirmed, ...(database ? { database } : {}) }))
  }

  async function run(): Promise<void> {
    const text = statement.trim()
    if (!text || busy) return
    setBusy(true)
    setError('')
    setElapsedMs(null)
    const started = Date.now()
    let ok = false
    try {
      let result: NoSqlGridAnswer
      try {
        result = await execute(false)
      } catch (requestError) {
        const parsed = parseAppError(requestError)
        if (parsed.code !== 'confirm_required') throw requestError
        const accepted = await services.confirm({
          title: `Confirm ${redis ? 'Redis command' : 'MongoDB statement'}`,
          message: parsed.message,
          confirmLabel: 'Run command',
          danger: true
        })
        if (!accepted) return
        result = await execute(true)
      }
      setAnswer(result)
      setSort([])
      setFilter({ columns: {}, search: '' })
      ok = true
    } catch (requestError) {
      const parsed = parseAppError(requestError)
      setError(parsed.message)
    } finally {
      const elapsed = Math.max(0, Date.now() - started)
      setElapsedMs(elapsed)
      const oldEntries = (queryHistoryByConnection.value[conn.id] ?? []).filter(entry => entry.driver === conn.driver)
      const entry: QueryHistoryEntry = { sql: text, at: new Date(started).toISOString(), elapsedMs: elapsed, ok, driver: conn.driver }
      const next = appendHistory(oldEntries, entry)
      const merged = mergeConnectionHistory(conn.id, next)
      void orca.storage.set(`history:${conn.id}`, merged).catch(() => {})
      setBusy(false)
    }
  }

  useEffect(() => {
    if (!props.isActive) return
    const onRun = () => { void run() }
    window.addEventListener('dbx:nosql-run', onRun)
    return () => window.removeEventListener('dbx:nosql-run', onRun)
  }, [props.isActive, run])

  function restoreHistory(index: number): void {
    if (!history.length) return
    const nextIndex = Math.min(history.length - 1, Math.max(0, index))
    setHistoryIndex(nextIndex)
    setStatement(history[nextIndex]?.sql ?? '')
  }

  async function exportResult(format: 'json' | 'csv' | 'sql' | 'markdown'): Promise<void> {
    if (!answer) return
    if (format !== 'json' && format !== 'csv') {
      services.notify('NoSQL console results export as JSON or CSV.', 'info')
      return
    }
    const records = answer.rows.map(row => Object.fromEntries(answer.columns.map((column, index) => [column.name, row[index] === null || row[index] === undefined ? null : displayCell(row[index]!)])))
    const data = format === 'json'
      ? JSON.stringify(records, null, 2)
      : [answer.columns.map(column => csvField(column.name)).join(','), ...answer.rows.map(row => answer.columns.map((_, index) => csvField(row[index] == null ? '' : displayCell(row[index]!))).join(','))].join('\r\n')
    const result = await services.saveAs({ suggestedName: `result.${format}`, mimeType: format === 'json' ? 'application/json' : 'text/csv', data })
    if (result.status === 'saved') services.notify(`Exported ${records.length.toLocaleString()} rows`)
  }

  const toolbar = <>
    <span class="nosql-result-summary">{answer?.summary ?? ''}</span>
    <button type="button" class="primary" onClick={() => void run()} disabled={busy || !statement.trim()}>{busy ? 'Running…' : 'Run'}</button>
    <button type="button" onClick={() => { setStatement(''); input.current?.focus() }}>Clear</button>
    <button type="button" onClick={() => setHistoryOpen(value => !value)} aria-expanded={historyOpen}>History</button>
  </>

  return <section class="nosql-console-tab" aria-label={title}>
    <div class="nosql-console-editor">
      <header class="nosql-console-heading"><span>{redis ? 'REDIS COMMAND' : 'MONGO STATEMENT'}{!redis && databases.length > 0 && <label class="nosql-console-db"> · db <select aria-label="Database" value={database} onChange={event => setDatabase(event.currentTarget.value)}>{databases.map(name => <option key={name} value={name}>{name}</option>)}</select></label>}</span><span>{conn.readOnly ? 'Read only' : 'Writes ask first'}</span></header>
      <textarea
        ref={input}
        aria-label={title}
        rows={redis ? 2 : 5}
        value={statement}
        placeholder={redis ? 'GET cache:profile:42' : 'db.users.find({"active": true}).sort({"createdAt": -1}).limit(50)'}
        onInput={event => setStatement(event.currentTarget.value)}
        onKeyDown={event => {
          if ((redis && event.key === 'Enter' && !event.shiftKey) || (!redis && (event.metaKey || event.ctrlKey) && event.key === 'Enter')) {
            event.preventDefault()
            void run()
          } else if (event.key === 'ArrowUp' && event.currentTarget.selectionStart === 0 && history.length) {
            event.preventDefault()
            restoreHistory(historyIndex < 0 ? 0 : historyIndex + 1)
          } else if (event.key === 'ArrowDown' && historyIndex >= 0) {
            event.preventDefault()
            if (historyIndex === 0) { setHistoryIndex(-1); setStatement('') }
            else restoreHistory(historyIndex - 1)
          }
        }}
      />
      <p class="nosql-console-hint">{redis ? 'Enter runs one command. Quote arguments that contain spaces.' : 'Ctrl/⌘+Enter runs the statement. Arguments use relaxed EJSON.'}</p>
      {error && <div class="nosql-error" role="alert">{error}</div>}
      {historyOpen && <aside class="nosql-history" aria-label="Command history">
        <strong>Recent commands</strong>
        {!history.length ? <span>No commands yet.</span> : history.map((entry, index) => <button type="button" key={`${entry.at}:${index}`} onClick={() => { setStatement(entry.sql); setHistoryOpen(false) }} title={entry.sql}><span>{entry.sql.replace(/\s+/g, ' ').slice(0, 96)}</span><time>{entry.ok ? 'Success' : 'Error'}</time></button>)}
      </aside>}
    </div>
    <div class="nosql-console-results">
      <Grid source={source} sort={sort} onSortChange={setSort} filter={filter} onFilterChange={setFilter} services={services} toolbar={toolbar} onExport={format => void exportResult(format)} onSelectionChange={props.isActive ? props.onSelectionChange : undefined} />
    </div>
  </section>
}
