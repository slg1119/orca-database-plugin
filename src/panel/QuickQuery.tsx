import { useCallback, useEffect, useMemo, useRef, useState } from 'preact/hooks'
import type { JSX } from 'preact'
import type { EditorView } from '@codemirror/view'
import type { CompletionSchema, ConnectionConfig } from '../shared/model.ts'
import type { JobState, StatementResult } from '../shared/protocol.ts'
import { LIMITS, parseAppError } from '../shared/protocol.ts'
import { classify, splitStatements, unlocksWrites, type Dialect } from '../shared/sql/index.ts'
import type { EditorServices } from '../editor/services.ts'
import { Grid } from '../editor/grid/Grid.tsx'
import type { GridFilterState, GridPage, GridSortState, GridSource } from '../editor/grid/types.ts'
import { SqlEditor } from '../editor/console/SqlEditor.tsx'
import {
  mapErrorPosition,
  reduceJobState,
  runQueryWithConfirmation,
  selectRunTarget,
  type RunTarget
} from '../editor/console/logic.ts'

type QueryError = { code: string; message: string; sql: string }
type ResultOutcome = Extract<NonNullable<StatementResult['outcome']>, { kind: 'rows' }>

function readOnlyBlock(sql: string, dialect: Dialect): string | null {
  for (const statement of splitStatements(sql, dialect)) {
    const kind = classify(statement.text, dialect)
    if (!['read', 'session', 'transaction'].includes(kind) || unlocksWrites(statement.text, dialect)) {
      return `${kind} statement blocked: ${statement.text.slice(0, 200)}`
    }
  }
  return null
}

export function QuickQuery(props: { conn: ConnectionConfig; services: EditorServices }): JSX.Element {
  const { conn, services } = props
  const dialect: Dialect = conn.driver === 'oracle' ? 'oracle' : conn.driver as Dialect
  const consoleId = useMemo(() => `panel-${crypto.randomUUID()}`, [conn.id])
  const editorHost = useRef<HTMLDivElement>(null)
  const editor = useRef<EditorView | null>(null)
  const activeJob = useRef<string | null>(null)
  const polling = useRef<ReturnType<typeof setInterval> | null>(null)
  const startedAt = useRef(0)
  const baseOffset = useRef(0)
  const [sql, setSql] = useState('SELECT 1;')
  const [completion, setCompletion] = useState<CompletionSchema>({})
  const [schema, setSchema] = useState<string | null>(null)
  const [colorScheme, setColorScheme] = useState<'light' | 'dark'>(() =>
    document.documentElement.classList.contains('dark') ? 'dark' : 'light'
  )
  const [errorPosition, setErrorPosition] = useState<number | null>(null)
  const [ready, setReady] = useState(false)
  const [starting, setStarting] = useState(false)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [job, setJob] = useState<JobState | null>(null)
  const [error, setError] = useState<QueryError | null>(null)
  const [sort, setSort] = useState<GridSortState>([])
  const [filter, setFilter] = useState<GridFilterState>({ columns: {}, search: '' })

  const applyJobUpdate = useCallback((incoming: JobState) => {
    if (activeJob.current !== incoming.jobId) return
    setJob(previous => reduceJobState(previous, incoming))
  }, [])

  const mountedRef = useRef(true)
  /** Opening the panel never asks for a password; `interactive` is for the Connect button. */
  const openConsole = useCallback(async (interactive: boolean) => {
    const call = <T,>(run: () => Promise<T>) => interactive ? services.withPassword(conn, run) : run()
    try {
      const opened = await call(() => services.request('console.open', { conn, consoleId }))
      if (!mountedRef.current) return
      setSchema(opened.currentSchema)
      const answer = await call(() => services.request('meta.completion', { conn }))
      if (!mountedRef.current) return
      setCompletion(answer.schemas)
      setError(null)
    } catch (cause) {
      if (mountedRef.current) {
        const parsed = parseAppError(cause)
        setError({ code: parsed.code, message: parsed.message, sql: '' })
      }
    } finally {
      if (mountedRef.current) setReady(true)
    }
  }, [conn, consoleId, services])

  useEffect(() => {
    const theme = orca.on('theme', ({ colorScheme: next }) => setColorScheme(next))
    mountedRef.current = true
    const unsubscribe = services.onEvent('query.update', applyJobUpdate)
    void openConsole(false)
    return () => {
      mountedRef.current = false
      theme.dispose()
      unsubscribe()
      if (polling.current !== null) clearInterval(polling.current)
      if (activeJob.current) void services.request('query.cancel', { jobId: activeJob.current }).catch(() => undefined)
      void services.request('console.close', { consoleId }).catch(() => undefined)
    }
  }, [conn, consoleId, services, applyJobUpdate, openConsole])

  useEffect(() => {
    if (!job) return
    const failure = job.statements.find(statement => statement.outcome?.kind === 'error')
    if (failure?.outcome?.kind === 'error' && failure.outcome.position !== undefined) {
      setErrorPosition(mapErrorPosition(baseOffset.current, failure.range, failure.outcome.position))
    }
    if (job.state !== 'running') {
      if (polling.current !== null) clearInterval(polling.current)
      polling.current = null
      activeJob.current = null
    }
  }, [job])

  const cancel = useCallback((): boolean => {
    const jobId = activeJob.current
    if (!jobId) return false
    void services.request('query.cancel', { jobId }).catch(cause => {
      services.notify(`Could not cancel query: ${parseAppError(cause).message}`, 'error')
    })
    return true
  }, [services])

  const launch = async (target: RunTarget) => {
    if (starting || job?.state === 'running') return
    if (conn.readOnly) {
      const blocked = readOnlyBlock(target.sql, dialect)
      if (blocked) {
        setError({ code: 'read_only', message: blocked, sql: target.sql })
        return
      }
    }
    if (new TextEncoder().encode(target.sql).byteLength > LIMITS.requestInputBytes) {
      setError({ code: 'too_large', message: 'SQL script is too large (64 KiB maximum).', sql: target.sql })
      return
    }

    setStarting(true)
    setJob(null)
    setError(null)
    setErrorPosition(null)
    setSort([])
    setFilter({ columns: {}, search: '' })
    baseOffset.current = target.baseOffset
    startedAt.current = Date.now()
    setElapsedMs(0)
    const outcome = await runQueryWithConfirmation(
      input => services.withPassword(conn, () => services.request('query.start', {
        conn,
        consoleId,
        sql: target.sql,
        maxRows: 200,
        confirmed: input.confirmed
      })),
      { confirmed: false },
      services.confirm
    )
    setStarting(false)
    if (outcome.kind === 'started') {
      activeJob.current = outcome.jobId
      setJob({ jobId: outcome.jobId, consoleId, state: 'running', currentIndex: 0, statements: [] })
      polling.current = setInterval(() => {
        setElapsedMs(Date.now() - startedAt.current)
        void services.request('query.status', { jobId: outcome.jobId })
          .then(applyJobUpdate)
          .catch(cause => {
            const parsed = parseAppError(cause)
            if (parsed.code === 'stale') {
              setError({ code: parsed.code, message: parsed.message, sql: target.sql })
            }
          })
      }, 1000)
    } else if (outcome.kind === 'read_only' || outcome.kind === 'error') {
      setError({
        code: outcome.kind === 'read_only' ? 'read_only' : outcome.code,
        message: outcome.message,
        sql: target.sql
      })
    }
  }

  const run = (mode: 'statement' | 'script') => {
    const view = editor.current
    if (!view) return
    const selection = view.state.selection.main
    const target = selectRunTarget(view.state.doc.toString(), dialect, { from: selection.from, to: selection.to }, mode)
    if (!target) {
      services.notify('There is no SQL statement to run.', 'info')
      return
    }
    void launch(target)
  }

  const result = job?.statements
    .map(statement => statement.outcome)
    .filter((outcome): outcome is ResultOutcome => outcome?.kind === 'rows')
    .at(-1)
  const statementError = job?.statements
    .map(statement => statement.outcome)
    .find(outcome => outcome?.kind === 'error')
  const protocolFilter = useMemo(() => ({
    columns: Object.fromEntries(Object.entries(filter.columns).map(([column, value]) => [String(column), value])),
    search: filter.search
  }), [filter])
  const source: GridSource | null = useMemo(() => result ? ({
    columns: result.columns,
    async load(offset, limit): Promise<GridPage> {
      const page = await services.request('result.page', {
        resultId: result.resultId,
        offset,
        limit,
        sort,
        filter: protocolFilter
      })
      return { rows: page.rows, total: page.filteredRows, hasMore: offset + page.rows.length < page.filteredRows }
    },
    cell(row, col) {
      return services.request('result.cell', {
        resultId: result.resultId,
        row,
        col,
        sort,
        filter: protocolFilter
      })
    }
  }) : null, [result, services, protocolFilter, sort])

  useEffect(() => () => {
    if (result) void services.request('result.release', { resultId: result.resultId }).catch(() => undefined)
  }, [result?.resultId, services])

  const isRunning = starting || job?.state === 'running'
  const rowStatements = job?.statements.filter(statement => statement.outcome?.kind === 'rows').length ?? 0
  const progress = job?.state === 'running' ? `Running · ${(elapsedMs / 1000).toFixed(1)}s` : ''

  return <>
    <section class="dbx-panel-query" aria-label="Quick query">
      <header class="dbx-panel-query-toolbar">
        <strong>Quick query{schema ? ` · ${schema}` : ''}</strong>
        <div class="dbx-panel-query-actions">
          {conn.readOnly && <span class="dbx-readonly-badge">Read only</span>}
          <button type="button" class="primary" disabled={!ready || isRunning} onClick={() => run('statement')} title="Run statement (Cmd/Ctrl+Enter)">▶ Run</button>
          <button type="button" disabled={!ready || job?.state !== 'running'} onClick={() => { cancel() }} title="Cancel (Escape)">Cancel</button>
        </div>
      </header>
      <div class="dbx-editor-host dbx-panel-editor-host" ref={editorHost} />
      <SqlEditor
        host={editorHost}
        controller={editor}
        value={sql}
        dialect={dialect}
        schema={schema}
        completion={completion}
        colorScheme={colorScheme}
        errorPosition={errorPosition}
        onChange={setSql}
        onRunStatement={() => run('statement')}
        onRunScript={() => run('script')}
        onCancel={cancel}
      />
    </section>

    <section class="dbx-panel-results" aria-label="Query results">
      <header class="dbx-panel-results-heading">
        <strong>Results</strong>
        <span>{progress || (job?.statements.length && job.statements.length > 1
          ? `${job.statements.length} statements · last rows result`
          : '')}</span>
      </header>
      {job?.sessionReset && <p class="dbx-panel-query-message is-warning">The database session was reopened; session state was reset.</p>}
      {error?.code === 'needs_password' ? <p class="dbx-panel-query-message">
        Enter this connection's password to connect.{' '}
        <button type="button" class="primary" onClick={() => void openConsole(true)}>Connect</button>
      </p> : (error || statementError?.kind === 'error') && <p class="dbx-panel-query-message is-error" role="alert">
        {error ? `${error.code}: ${error.message}` : statementError?.kind === 'error' ? `${statementError.code}: ${statementError.message}` : ''}
      </p>}
      <div class="dbx-panel-result-area">
        {result && source
          ? <Grid
            source={source}
            sort={sort}
            onSortChange={setSort}
            filter={filter}
            onFilterChange={setFilter}
            services={services}
          />
          : <p class="dbx-panel-query-message">{ready ? 'Run a SQL statement to see its result.' : 'Connecting to database…'}</p>}
      </div>
      {rowStatements > 1 && <div class="dbx-panel-statement-count">Showing the last of {rowStatements} row results.</div>}
    </section>
  </>
}
