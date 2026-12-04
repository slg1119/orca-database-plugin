import type * as preact from 'preact'
import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { EditorView } from '@codemirror/view'
import type { Column, ConnectionConfig, CompletionSchema, SchemaInfo } from '../../shared/model.ts'
import type { JobState, StatementResult } from '../../shared/protocol.ts'
import { LIMITS, parseAppError } from '../../shared/protocol.ts'
import { classify, type Dialect } from '../../shared/sql/index.ts'
import type { EditorServices } from '../services.ts'
import { handleConsoleSplitKeydown } from './keyboard.ts'
import { bindConsoleFlushTriggers, createConsolePersistence, restoreConsole, runAfterConsolePersistence, type ConsoleRecord, type ConsoleStorage } from './persistence.ts'
import { SqlEditor } from './SqlEditor.tsx'
import { formatRowCount } from '../row-count.ts'
import { activeConsoleTools, activeCursor, activeResultStatus, historyInsertRequest, mergeConnectionHistory } from '../shell/state.ts'
import {
  appendHistory,
  mapErrorPosition,
  normalizeMaxRows,
  reduceJobState,
  runQueryWithConfirmation,
  searchHistory,
  selectRunTarget,
  type QueryHistoryEntry,
  type RunTarget,
} from './logic.ts'

export type ResultViewProps = {
  tabId: string
  resultId: string
  columns: Column[]
  rowCount: number
  truncated: boolean
  onFetchAll(): void
}

const consoleSplitById = new Map<string, number>()

export function ConsoleTab(props: {
  tabId: string
  isActive: boolean
  conn: ConnectionConfig
  consoleId: string
  services: EditorServices
  /** Renders a rows result; the coordinator passes the grid module's ResultGrid. */
  renderResult: (result: ResultViewProps) => preact.ComponentChildren
}): preact.JSX.Element {
  const { conn, consoleId, services } = props
  const [sqlText, setSqlText] = useState('')
  const [schema, setSchema] = useState<string | null>(null)
  const [schemas, setSchemas] = useState<SchemaInfo[]>([])
  const [completion, setCompletion] = useState<CompletionSchema>({})
  const [maxRows, setMaxRows] = useState<number>(LIMITS.defaultMaxRows)
  const [jobState, setJobState] = useState<JobState | null>(null)
  const [starting, setStarting] = useState(false)
  const [elapsedTick, setElapsedTick] = useState(Date.now())
  const [errorPosition, setErrorPosition] = useState<number | null>(null)
  const [outputError, setOutputError] = useState<{ sql: string; code: string; message: string; elapsedMs: number } | null>(null)
  const [activeTab, setActiveTab] = useState('output')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyEntries, setHistoryEntries] = useState<QueryHistoryEntry[]>([])
  const [historySearch, setHistorySearch] = useState('')
  const [ready, setReady] = useState(false)
  const [editorPercent, setEditorPercentState] = useState(() => consoleSplitById.get(consoleId) ?? 45)
  const [colorScheme, setColorScheme] = useState<'light' | 'dark'>(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light',
  )
  const editorHost = useRef<HTMLDivElement>(null)
  const consoleRoot = useRef<HTMLElement>(null)
  const splitDrag = useRef<{ pointerId: number; top: number; height: number } | null>(null)
  const editorRef = useRef<EditorView | null>(null)
  const persistenceRef = useRef<ReturnType<typeof createConsolePersistence> | null>(null)
  const activeJobRef = useRef<string | null>(null)
  const queryBusyRef = useRef(false)
  const jobSqlRef = useRef('')
  const jobBaseOffsetRef = useRef(0)
  const jobStartedAtRef = useRef(0)
  const recordedJobsRef = useRef(new Set<string>())
  const schemaRef = useRef<string | null>(null)
  const pollingRef = useRef<ReturnType<typeof setInterval> | null>(null)
  const runStatementRef = useRef<() => void>(() => {})
  const runScriptRef = useRef<() => void>(() => {})
  const cancelRef = useRef<() => boolean>(() => false)
  const chooseSchemaRef = useRef<(value: string) => void>(() => {})
  const setMaxRowsRef = useRef<(value: number) => void>(() => {})
  const readyRef = useRef(ready)
  const sqlRef = useRef(sqlText)
  const sessionResetNotifiedRef = useRef(new Set<string>())

  const minimumSplitPercent = () => {
    const root = consoleRoot.current
    const toolbar = root?.querySelector<HTMLElement>('.dbx-console-toolbar')
    if (!root || !toolbar) return 10
    const availableHeight = root.clientHeight - toolbar.offsetHeight - 8
    return availableHeight > 0 ? Math.min(50, 80 / availableHeight * 100) : 50
  }

  const setEditorPercent = (value: number) => {
    const minimum = minimumSplitPercent()
    const next = Math.max(minimum, Math.min(100 - minimum, value))
    consoleSplitById.set(consoleId, next)
    setEditorPercentState(next)
  }

  schemaRef.current = schema
  readyRef.current = ready
  sqlRef.current = sqlText

  const dialect: Dialect = conn.driver === 'oracle' ? 'oracle' : conn.driver as Dialect
  const rowsResults = useMemo(() => {
    if (!jobState) return []
    return jobState.statements
      .filter((statement) => statement.outcome?.kind === 'rows')
      .slice(0, LIMITS.scriptMaxResults)
  }, [jobState])
  const isRunning = starting || jobState?.state === 'running'
  const elapsedMs = isRunning && jobStartedAtRef.current > 0 ? Math.max(0, elapsedTick - jobStartedAtRef.current) : 0
  const visibleHistory = useMemo(() => searchHistory(historyEntries, historySearch), [historyEntries, historySearch])
  const pendingHistoryInsert = historyInsertRequest.value

  const saveHistory = (entries: QueryHistoryEntry[]) => {
    const merged = mergeConnectionHistory(conn.id, entries)
    setHistoryEntries(merged)
    void orca.storage.set(`history:${conn.id}`, merged).catch((error: unknown) => {
      services.notify(`Could not save query history: ${parseAppError(error).message}`, 'error')
    })
  }

  const insertHistorySql = (entry: QueryHistoryEntry, replace: boolean) => {
    const view = editorRef.current
    if (!view) return
    const { from, to, head } = view.state.selection.main
    const change = replace
      ? { from: 0, to: view.state.doc.length, insert: entry.sql }
      : { from, to, insert: entry.sql }
    const cursor = replace ? entry.sql.length : head + entry.sql.length
    view.dispatch({ changes: change, selection: { anchor: cursor, head: cursor }, scrollIntoView: true })
    view.focus()
  }

  const applyJobUpdate = (incoming: JobState) => {
    if (activeJobRef.current !== incoming.jobId) return
    setJobState((previous) => reduceJobState(previous, incoming))
  }

  const loadMetadata = async (initialSchema: string | null) => {
    const [schemaAnswer, completionAnswer] = await Promise.all([
      services.withPassword(conn, () => services.request('meta.schemas', { conn })),
      services.withPassword(conn, () => services.request('meta.completion', { conn })),
    ])
    setSchemas(schemaAnswer.schemas)
    setCompletion(completionAnswer.schemas)
    if (initialSchema === null && schemaAnswer.current !== null) {
      setSchema(schemaAnswer.current)
    }
  }

  const chooseSchema = async (nextSchema: string) => {
    if (!nextSchema || nextSchema === schemaRef.current) return
    try {
      const answer = await services.withPassword(conn, () => services.request('console.setSchema', {
        conn,
        consoleId,
        schema: nextSchema,
      }))
      const current = answer.currentSchema ?? nextSchema
      schemaRef.current = current
      setSchema(current)
      const answerCompletion = await services.withPassword(conn, () => services.request('meta.completion', { conn }))
      setCompletion(answerCompletion.schemas)
    } catch (error) {
      services.notify(`Could not change schema: ${parseAppError(error).message}`, 'error')
    }
  }

  const cancel = (): boolean => {
    const jobId = activeJobRef.current
    if (!jobId) return false
    void services.request('query.cancel', { jobId }).catch((error: unknown) => {
      services.notify(`Could not cancel query: ${parseAppError(error).message}`, 'error')
    })
    return true
  }

  const launchQuery = async (target: RunTarget, rowsLimit: number) => {
    if (queryBusyRef.current || starting || jobState?.state === 'running') return
    queryBusyRef.current = true
    setErrorPosition(null)
    setOutputError(null)
    setJobState(null)
    setActiveTab('output')
    setStarting(true)
    jobSqlRef.current = target.sql
    jobBaseOffsetRef.current = target.baseOffset
    jobStartedAtRef.current = Date.now()
    setElapsedTick(jobStartedAtRef.current)
    const startedAt = jobStartedAtRef.current
    const startQuery = () => runQueryWithConfirmation(
      (input) => services.withPassword(conn, () => services.request('query.start', {
        conn,
        consoleId,
        sql: target.sql,
        maxRows: rowsLimit,
        confirmed: input.confirmed,
      })),
      { confirmed: false },
      services.confirm,
    )
    let outcome: Awaited<ReturnType<typeof runQueryWithConfirmation>>
    try {
      const persistence = persistenceRef.current
      if (!persistence) throw new Error('Console persistence is not ready')
      outcome = await runAfterConsolePersistence(persistence, {
        id: consoleId,
        title: `Console: ${conn.name}`,
        sql: editorRef.current?.state.doc.toString() ?? sqlRef.current,
        schema: schemaRef.current,
      }, startQuery)
    } catch (error) {
      setStarting(false)
      queryBusyRef.current = false
      const parsed = parseAppError(error)
      setOutputError({
        sql: target.sql,
        code: parsed.code,
        message: `Could not save the console before running: ${parsed.message}`,
        elapsedMs: Date.now() - startedAt,
      })
      return
    }
    setStarting(false)
    if (outcome.kind === 'started') {
      activeJobRef.current = outcome.jobId
      setJobState({
        jobId: outcome.jobId,
        consoleId,
        state: 'running',
        currentIndex: 0,
        statements: [],
      })
      pollingRef.current = setInterval(() => {
        setElapsedTick(Date.now())
        void services.request('query.status', { jobId: outcome.jobId })
          .then((status) => {
            if (activeJobRef.current === outcome.jobId) applyJobUpdate(status)
          })
          .catch((error: unknown) => {
            const parsed = parseAppError(error)
            if (parsed.code === 'stale') {
              applyJobUpdate({
                jobId: outcome.jobId,
                consoleId,
                state: 'error',
                currentIndex: 0,
                statements: [],
              })
              setOutputError({ sql: target.sql, code: parsed.code, message: parsed.message, elapsedMs: Date.now() - startedAt })
            }
          })
      }, 2000)
    } else if (outcome.kind === 'read_only' || outcome.kind === 'error') {
      queryBusyRef.current = false
      const code = outcome.kind === 'read_only' ? 'read_only' : outcome.code
      setOutputError({ sql: target.sql, code, message: outcome.message, elapsedMs: Date.now() - startedAt })
    } else queryBusyRef.current = false
  }

  const run = (mode: 'statement' | 'script') => {
    const view = editorRef.current
    if (!view) return
    const selection = view.state.selection.main
    const target = selectRunTarget(view.state.doc.toString(), dialect, { from: selection.from, to: selection.to }, mode)
    if (!target) {
      services.notify('There is no SQL statement to run.', 'info')
      return
    }
    if (new TextEncoder().encode(target.sql).length > LIMITS.requestInputBytes) {
      setOutputError({ sql: target.sql, code: 'too_large', message: 'SQL script is too large (64 KiB maximum).', elapsedMs: 0 })
      setActiveTab('output')
      return
    }
    void launchQuery(target, maxRows)
  }

  runStatementRef.current = () => run('statement')
  runScriptRef.current = () => run('script')
  cancelRef.current = cancel
  chooseSchemaRef.current = value => { void chooseSchema(value) }
  setMaxRowsRef.current = value => setMaxRows(normalizeMaxRows(value))
  const toolbarRun = useCallback(() => runStatementRef.current(), [])
  const toolbarRunScript = useCallback(() => runScriptRef.current(), [])
  const toolbarCancel = useCallback(() => cancelRef.current(), [])
  const toolbarChooseSchema = useCallback((value: string) => chooseSchemaRef.current(value), [])
  const toolbarSetMaxRows = useCallback((value: number) => setMaxRowsRef.current(value), [])
  const toolbarInsertSql = useCallback((sql: string, replace = false) => {
    const view = editorRef.current
    if (!view) return
    const { from, to, head } = view.state.selection.main
    const change = replace ? { from: 0, to: view.state.doc.length, insert: sql } : { from, to, insert: sql }
    const cursor = replace ? sql.length : head + sql.length
    view.dispatch({ changes: change, selection: { anchor: cursor, head: cursor }, scrollIntoView: true })
    view.focus()
  }, [])

  useEffect(() => {
    if (!props.isActive) {
      if (activeConsoleTools.value?.consoleId === consoleId) activeConsoleTools.value = null
      return
    }
    activeConsoleTools.value = {
      conn, consoleId, schema, schemas, isRunning, maxRows, historyEntries,
      run: toolbarRun, runScript: toolbarRunScript, cancel: toolbarCancel,
      chooseSchema: toolbarChooseSchema, setMaxRows: toolbarSetMaxRows, insertSql: toolbarInsertSql,
    }
    return () => {
      if (activeConsoleTools.value?.consoleId === consoleId) activeConsoleTools.value = null
    }
  }, [props.isActive, conn, consoleId, schema, schemas, isRunning, maxRows, toolbarRun, toolbarRunScript, toolbarCancel, toolbarChooseSchema, toolbarSetMaxRows, toolbarInsertSql])

  useEffect(() => {
    if (!props.isActive) return
    const lastStatement = jobState?.statements.at(-1)
    const lastRows = rowsResults.at(-1)?.outcome
    const rowCount = lastRows?.kind === 'rows' ? lastRows.rowCount : null
    const finalElapsed = isRunning ? elapsedMs : outputError?.elapsedMs ?? lastStatement?.elapsedMs ?? null
    activeResultStatus.value = { tabId: props.tabId, rowCount, elapsedMs: finalElapsed }
  }, [props.isActive, props.tabId, rowsResults, jobState, isRunning, elapsedMs, outputError])

  useEffect(() => {
    if (!ready || pendingHistoryInsert?.consoleId !== consoleId || !pendingHistoryInsert) return
    toolbarInsertSql(pendingHistoryInsert.sql)
    if (historyInsertRequest.value?.nonce === pendingHistoryInsert.nonce) historyInsertRequest.value = null
  }, [ready, consoleId, pendingHistoryInsert, toolbarInsertSql])

  const runFetchAll = (statement: StatementResult) => {
    const statementText = jobSqlRef.current.slice(statement.range[0], statement.range[1]) || statement.sql
    if (classify(statementText, dialect) !== 'read') return
    void launchQuery({ sql: statementText, baseOffset: 0 }, LIMITS.fetchAllRows)
  }

  useEffect(() => {
    const theme = orca.on('theme', ({ colorScheme: next }) => setColorScheme(next))
    const storage: ConsoleStorage = {
      get: (key) => orca.storage.get(key),
      set: (key, value) => orca.storage.set(key, value),
    }
    const persistence = createConsolePersistence(storage, conn.id, consoleId)
    persistenceRef.current = persistence
    const flushConsole = () => {
      if (!readyRef.current) return Promise.resolve()
      persistence.schedule({
        id: consoleId,
        title: `Console: ${conn.name}`,
        sql: editorRef.current?.state.doc.toString() ?? sqlRef.current,
        schema: schemaRef.current,
      })
      return persistence.flush()
    }
    const flushTriggers = bindConsoleFlushTriggers(
      flushConsole,
      handler => orca.on('editor.flush', handler),
      window,
      document,
      editorHost.current ?? undefined,
    )
    let disposed = false
    const open = async () => {
      try {
        const [saved, storedHistory] = await Promise.all([
          restoreConsole(storage, conn.id, consoleId).catch(() => null),
          orca.storage.get(`history:${conn.id}`).catch(() => null),
        ])
        if (disposed) return
        const loadedHistory = Array.isArray(storedHistory) ? storedHistory.filter((entry): entry is QueryHistoryEntry =>
          typeof entry === 'object' && entry !== null && typeof (entry as QueryHistoryEntry).sql === 'string' &&
          typeof (entry as QueryHistoryEntry).at === 'string' && typeof (entry as QueryHistoryEntry).elapsedMs === 'number' &&
          typeof (entry as QueryHistoryEntry).ok === 'boolean',
        ).slice(0, LIMITS.historyEntries) : []
        setHistoryEntries(mergeConnectionHistory(conn.id, loadedHistory))
        if (saved) {
          persistence.observe(saved)
          setSqlText(saved.sql)
          setSchema(saved.schema)
          schemaRef.current = saved.schema
        }
        setReady(true)
        const opened = await services.withPassword(conn, () => services.request('console.open', { conn, consoleId }))
        if (disposed) return
        const openedSchema = opened.currentSchema
        const desiredSchema = saved?.schema ?? openedSchema
        if (saved?.schema && saved.schema !== openedSchema) {
          const changed = await services.withPassword(conn, () => services.request('console.setSchema', {
            conn,
            consoleId,
            schema: saved.schema!,
          }))
          if (disposed) return
          setSchema(changed.currentSchema ?? saved.schema)
          schemaRef.current = changed.currentSchema ?? saved.schema
        } else {
          setSchema(desiredSchema)
          schemaRef.current = desiredSchema
        }
        await loadMetadata(desiredSchema)
      } catch (error) {
        if (!disposed) {
          const parsed = parseAppError(error)
          setOutputError({ sql: '', code: parsed.code, message: parsed.message, elapsedMs: 0 })
          setReady(true)
        }
      }
    }
    void open()

    const unsubscribe = services.onEvent('query.update', (payload) => {
      if (payload.consoleId !== consoleId || payload.jobId !== activeJobRef.current) return
      applyJobUpdate(payload)
    })

    return () => {
      disposed = true
      theme.dispose()
      flushTriggers.dispose()
      unsubscribe()
      if (pollingRef.current !== null) clearInterval(pollingRef.current)
      if (readyRef.current) void flushConsole()
      persistence.dispose()
      if (activeJobRef.current) cancel()
      void services.request('console.close', { consoleId }).catch(() => {})
    }
  }, [])

  useEffect(() => {
    if (!jobState) return
    const error = jobState.statements.find((statement) => statement.outcome?.kind === 'error')
    if (error?.outcome?.kind === 'error' && error.outcome.position !== undefined) {
      setErrorPosition(mapErrorPosition(jobBaseOffsetRef.current, error.range, error.outcome.position))
    }
    if (jobState.sessionReset && !sessionResetNotifiedRef.current.has(jobState.jobId)) {
      sessionResetNotifiedRef.current.add(jobState.jobId)
      services.notify('The database session was reopened; session state was reset.', 'info')
    }
    if (jobState.state !== 'running') {
      queryBusyRef.current = false
      if (pollingRef.current !== null) clearInterval(pollingRef.current)
      pollingRef.current = null
      activeJobRef.current = null
    }
  }, [jobState])

  useEffect(() => {
    if (!ready) return
    persistenceRef.current?.schedule({
      id: consoleId,
      title: `Console: ${conn.name}`,
      sql: sqlText,
      schema,
    })
  }, [ready, sqlText, schema, conn.name, consoleId])

  useEffect(() => {
    if (!jobState || jobState.state === 'running' || recordedJobsRef.current.has(jobState.jobId)) return
    recordedJobsRef.current.add(jobState.jobId)
    const ok = jobState.state === 'done' && jobState.statements.every((statement) => statement.outcome?.kind !== 'error')
    saveHistory(appendHistory(historyEntries, {
      sql: jobSqlRef.current,
      at: new Date(jobStartedAtRef.current || Date.now()).toISOString(),
      elapsedMs: Math.max(0, Date.now() - (jobStartedAtRef.current || Date.now())),
      ok,
    }))
    // Show the first result grid when a run succeeds; failures stay on Messages.
    const firstRows = jobState.statements.find((statement) => statement.outcome?.kind === 'rows')
    if (ok && firstRows?.outcome?.kind === 'rows') setActiveTab(firstRows.outcome.resultId)
  }, [jobState])

  return (
    <main class="dbx-console" ref={consoleRoot} style={{ borderTopColor: connectionColor(conn), gridTemplateRows: `auto minmax(80px, ${editorPercent}fr) 8px minmax(80px, ${100 - editorPercent}fr)` }}>
      <header class="dbx-console-toolbar">
        <div class="dbx-console-actions">
          <button type="button" class="primary" onClick={() => run('statement')} disabled={isRunning} title="Run statement (Mod+Enter)">
            ▶ Run
          </button>
          <button type="button" onClick={() => run('script')} disabled={isRunning} title="Run script (Shift+Mod+Enter)">
            ⏵⏵ Script
          </button>
          <button type="button" onClick={cancel} disabled={!activeJobRef.current || jobState?.state !== 'running'} title="Cancel (Esc)">
            ■ Cancel
          </button>
          {isRunning && <span class="dbx-running-indicator"><span class="dbx-spinner" /> Running {formatElapsed(elapsedMs)}</span>}
        </div>
        <div class="dbx-console-options">
          {conn.readOnly && <span class="dbx-readonly-badge" title="This connection rejects writes">Read only</span>}
          <label>
            Schema
            <select value={schema ?? ''} onChange={(event) => void chooseSchema((event.currentTarget as HTMLSelectElement).value)}>
              {!schema && <option value="">Server default</option>}
              {schema && !schemas.some((item) => item.name === schema) && <option value={schema}>{schema}</option>}
              {schemas.map((item) => <option value={item.name}>{item.name}</option>)}
            </select>
          </label>
          <label>
            Max rows
            <select value={maxRows} onChange={(event) => setMaxRows(normalizeMaxRows(Number((event.currentTarget as HTMLSelectElement).value)))}>
              {LIMITS.maxRowsChoices.map((value) => <option value={value}>{value.toLocaleString()}</option>)}
            </select>
          </label>
          <button type="button" class={historyOpen ? 'dbx-history-toggle active' : 'dbx-history-toggle'} onClick={() => setHistoryOpen((open) => !open)}>
            History
          </button>
        </div>
      </header>

      <section class="dbx-editor-area" aria-label="SQL editor">
        <div class="dbx-editor-host" ref={editorHost} />
        {errorPosition !== null && <span class="dbx-editor-error-label" role="status">Error position</span>}
      </section>

      <div class="dbx-console-splitter" role="separator" aria-orientation="horizontal" aria-label="Resize SQL editor and query output" aria-valuemin={Math.floor(minimumSplitPercent())} aria-valuemax={Math.ceil(100 - minimumSplitPercent())} aria-valuenow={Math.round(editorPercent)} aria-valuetext={`${Math.round(editorPercent)}% editor`} tabIndex={0}
        onPointerDown={event => {
          const root = consoleRoot.current
          const toolbar = root?.querySelector<HTMLElement>('.dbx-console-toolbar')
          const editorArea = root?.querySelector<HTMLElement>('.dbx-editor-area')
          if (!root || !toolbar || !editorArea) return
          const height = root.clientHeight - toolbar.offsetHeight - 8
          if (height < 160) return
          splitDrag.current = { pointerId: event.pointerId, top: editorArea.getBoundingClientRect().top, height }
          event.currentTarget.setPointerCapture(event.pointerId)
        }}
        onPointerMove={event => {
          const drag = splitDrag.current
          if (!drag || drag.pointerId !== event.pointerId) return
          setEditorPercent((event.clientY - drag.top) / drag.height * 100)
        }}
        onPointerUp={event => {
          if (splitDrag.current?.pointerId !== event.pointerId) return
          splitDrag.current = null
          if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
        }}
        onPointerCancel={() => { splitDrag.current = null }}
        onKeyDown={event => handleConsoleSplitKeydown(event, editorPercent, minimumSplitPercent(), setEditorPercent)} />

      <section class="dbx-output-area" aria-label="Query output">
        <nav class="dbx-result-tabs" aria-label="Results">
          {rowsResults.map((statement, resultIndex) => statement.outcome?.kind === 'rows' && (
            <button
              type="button"
              class={activeTab === statement.outcome.resultId ? 'active' : ''}
              onClick={() => setActiveTab(statement.outcome?.kind === 'rows' ? statement.outcome.resultId : 'output')}
            >
              {resultIndex === 0 ? `RESULT · ${formatRowCount(statement.outcome.rowCount)}` : `RESULT ${resultIndex + 1} · ${formatRowCount(statement.outcome.rowCount)}`}
            </button>
          ))}
          <button type="button" class={activeTab === 'output' ? 'active' : ''} onClick={() => setActiveTab('output')}>MESSAGES</button>
        </nav>
        {activeTab === 'output' ? (
          <div class="dbx-output-log" aria-live="polite">
            {jobState?.sessionReset && <p class="dbx-session-warning">The database session was reopened; session state was reset.</p>}
            {jobState?.statements.map((statement) => statement.outcome && (
              <OutputLine key={statement.index} statement={statement} at={jobStartedAtRef.current} />
            ))}
            {outputError && <div class="dbx-output-line is-error">
              <time>{formatClock(jobStartedAtRef.current || Date.now())}</time>
              <code>{shortSql(outputError.sql)}</code>
              <span>{formatElapsed(outputError.elapsedMs)}</span>
              <strong>{outputError.code}: {outputError.message}</strong>
            </div>}
            {!jobState?.statements.length && !outputError && !isRunning && <p class="dbx-empty-output">Run a SQL statement to see its output.</p>}
          </div>
        ) : rowsResults.map((statement) => {
          if (statement.outcome?.kind !== 'rows' || statement.outcome.resultId !== activeTab) return null
          const result = statement.outcome
          return <div class="dbx-result-view" key={result.resultId}>
            {props.renderResult({
              tabId: props.tabId,
              resultId: result.resultId,
              columns: result.columns,
              rowCount: result.rowCount,
              truncated: result.truncated,
              onFetchAll: () => runFetchAll(statement),
            })}
          </div>
        })}
        {historyOpen && <aside class="dbx-history-panel" aria-label="Query history">
          <div class="dbx-history-header"><strong>Query history</strong><button type="button" onClick={() => setHistoryOpen(false)} aria-label="Close history">×</button></div>
          <input type="search" value={historySearch} onInput={(event) => setHistorySearch((event.currentTarget as HTMLInputElement).value)} placeholder="Search SQL" />
          <ol>
            {visibleHistory.map((entry) => <li>
              <button type="button" onClick={() => insertHistorySql(entry, false)} onDblClick={() => insertHistorySql(entry, true)} title="Click to insert; double-click to replace">
                <span>{shortSql(entry.sql)}</span>
                <small>{formatClock(Date.parse(entry.at))} · {formatElapsed(entry.elapsedMs)} · {entry.ok ? 'ok' : 'error'}</small>
              </button>
            </li>)}
          </ol>
        </aside>}
      </section>

      <SqlEditor
        host={editorHost}
        controller={editorRef}
        value={sqlText}
        dialect={dialect}
        schema={schema}
        completion={completion}
        colorScheme={colorScheme}
        errorPosition={errorPosition}
        onChange={(value) => {
          sqlRef.current = value
          persistenceRef.current?.writeMirror({
            id: consoleId,
            title: `Console: ${conn.name}`,
            sql: value,
            schema: schemaRef.current,
          })
          setSqlText(value)
          setErrorPosition(null)
        }}
        onRunStatement={() => run('statement')}
        onRunScript={() => run('script')}
        onCancel={cancel}
        onCursorChange={(line, column) => {
          if (props.isActive) activeCursor.value = { tabId: props.tabId, line, column }
        }}
      />
    </main>
  )
}

function connectionColor(conn: ConnectionConfig): string {
  const colors: Record<string, string> = {
    red: 'var(--dbx-connection-red)',
    orange: 'var(--dbx-connection-orange)',
    yellow: 'var(--dbx-connection-yellow)',
    green: 'var(--dbx-connection-green)',
    blue: 'var(--dbx-connection-blue)',
    purple: 'var(--dbx-connection-purple)',
  }
  return conn.color ? colors[conn.color] ?? 'var(--dbx-accent)' : 'var(--dbx-accent)'
}

function OutputLine({ statement, at }: { statement: StatementResult; at: number }): preact.JSX.Element {
  const outcome = statement.outcome
  let message = 'running'
  let isError = false
  if (outcome?.kind === 'rows') message = `${formatRowCount(outcome.rowCount)}${outcome.truncated ? ' (truncated)' : ''}`
  else if (outcome?.kind === 'update') message = formatRowCount(outcome.affected, 'affected')
  else if (outcome?.kind === 'ok') message = 'ok'
  else if (outcome?.kind === 'skipped') message = 'skipped'
  else if (outcome?.kind === 'error') { message = `${outcome.code}: ${outcome.message}`; isError = true }
  return <div class={isError ? 'dbx-output-line is-error' : 'dbx-output-line'}>
    <time>{formatClock(at)}</time>
    <code title={statement.sql}>{shortSql(statement.sql)}</code>
    <span>{formatElapsed(statement.elapsedMs)}</span>
    <strong>{message}</strong>
  </div>
}

function formatClock(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '—'
  return new Date(timestamp).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
}

function formatElapsed(milliseconds: number): string {
  if (milliseconds < 1000) return `${Math.max(0, Math.round(milliseconds))} ms`
  return `${(milliseconds / 1000).toFixed(1)} s`
}

function shortSql(sqlText: string): string {
  const singleLine = sqlText.replace(/\s+/g, ' ').trim()
  return singleLine.length > 140 ? `${singleLine.slice(0, 137)}…` : singleLine || '(empty SQL)'
}
