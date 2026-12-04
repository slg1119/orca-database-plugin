import type { OrcaWorkerApi } from 'orca/worker'
import type { ConnectionConfig } from '../shared/model.ts'
import type { SqlDriverId } from '../shared/model.ts'
import type { JobState, StatementResult } from '../shared/protocol.ts'
import { appError, LIMITS, parseAppError } from '../shared/protocol.ts'
import { classify, isDangerous, splitStatements, unlocksWrites } from '../shared/sql/index.ts'
import type { SessionClock } from './sessions.ts'
import { SessionManager } from './sessions.ts'
import { ResultStore } from './results.ts'
import type { Driver } from './drivers/driver.ts'
import { describeDriverError } from './util/errors.ts'

const MAX_STATEMENTS_PER_JOB = 500

type StartJob = {
  conn: ConnectionConfig
  consoleId: string
  sql: string
  maxRows: number
  confirmed: boolean
  panelId: string
}

type RunningJob = {
  state: JobState
  conn: ConnectionConfig
  panelId: string
  session?: import('./drivers/driver.ts').Session
  cancelRequested: boolean
  timer?: unknown
  resultIds: string[]
}

const defaultClock: SessionClock = {
  now: () => Date.now(),
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>)
}

export class JobRunner {
  private readonly sessions: SessionManager
  private readonly results: ResultStore
  private readonly orca: OrcaWorkerApi
  private readonly clock: SessionClock
  private readonly jobs = new Map<string, RunningJob>()
  private readonly activeConsoles = new Map<string, string>()
  private readonly resultDrivers = new Map<string, Driver>()
  private nextId = 1

  constructor(orca: OrcaWorkerApi, sessions: SessionManager, results: ResultStore, options?: { clock?: SessionClock }) {
    this.orca = orca
    this.sessions = sessions
    this.results = results
    this.clock = options?.clock ?? defaultClock
  }

  start(input: StartJob): { jobId: string } {
    if (!input.conn || !input.consoleId || typeof input.sql !== 'string' || !input.panelId) {
      throw appError('invalid', 'Connection, console, SQL and panel are required')
    }
    if (!Number.isInteger(input.maxRows) || input.maxRows < 1 || input.maxRows > LIMITS.fetchAllRows) {
      throw appError('invalid', 'maxRows must be a positive integer no greater than 100000')
    }
    if (input.conn.driver !== 'postgres' && input.conn.driver !== 'mysql' && input.conn.driver !== 'oracle') {
      throw appError('invalid', 'SQL consoles require a PostgreSQL, MySQL, or Oracle connection')
    }
    const dialect: SqlDriverId = input.conn.driver
    const statements = splitStatements(input.sql, dialect)
    if (statements.length > MAX_STATEMENTS_PER_JOB) {
      throw appError('invalid', 'Scripts are limited to 500 statements per query')
    }
    const active = this.activeConsoles.get(input.consoleId)
    if (active) throw appError('conflict', `Console ${input.consoleId} already has a running query`)
    if (input.conn.readOnly) {
      for (const statement of statements) {
        const kind = classify(statement.text, dialect)
        if (!['read', 'session', 'transaction'].includes(kind) || unlocksWrites(statement.text, dialect)) {
          throw appError('read_only', `${kind} statement blocked: ${statement.text.slice(0, 200)}`)
        }
      }
    }
    if (!input.confirmed) {
      const reasons = statements.flatMap((statement, index) => {
        const reason = isDangerous(statement.text, dialect)
        return reason ? [`${index + 1}: ${reason}`] : []
      })
      if (reasons.length) throw appError('confirm_required', reasons.join('; '))
    }

    const jobId = `j-${this.nextId++}`
    const state: JobState = {
      jobId,
      consoleId: input.consoleId,
      state: 'running',
      currentIndex: 0,
      statements: statements.map((statement, index): StatementResult => ({
        index,
        sql: statement.text.slice(0, 200),
        range: [statement.start, statement.end],
        elapsedMs: 0,
        outcome: null
      }))
    }
    const job: RunningJob = { state, conn: input.conn, panelId: input.panelId, cancelRequested: false, resultIds: [] }
    this.jobs.set(jobId, job)
    this.activeConsoles.set(input.consoleId, jobId)
    void this.run(job, statements, input.maxRows)
    return { jobId }
  }

  private post(job: RunningJob): void {
    this.orca.panels.post('query.update', job.state, { panel: job.panelId })
  }

  private keepResult(job: RunningJob, resultId: string): void {
    job.resultIds.push(resultId)
    for (const [id] of this.resultDrivers) if (!this.results.has(id)) this.resultDrivers.delete(id)
    while (job.resultIds.length > LIMITS.scriptMaxResults) {
      const expired = job.resultIds.shift()!
      this.results.release(expired)
      this.resultDrivers.delete(expired)
    }
  }

  private async run(job: RunningJob, statements: ReturnType<typeof splitStatements>, maxRows: number): Promise<void> {
    try {
      if (job.cancelRequested) {
        job.state.state = 'cancelled'
        if (job.state.statements[0]) job.state.statements[0].outcome = { kind: 'error', code: 'cancelled', message: 'Query cancelled' }
        for (let index = 1; index < job.state.statements.length; index++) job.state.statements[index]!.outcome = { kind: 'skipped' }
        this.post(job)
        return
      }
      const consoleSession = await this.sessions.console(job.conn, job.state.consoleId)
      job.session = consoleSession.session
      if (consoleSession.reopened) job.state.sessionReset = true
      this.sessions.markConsoleBusy(job.state.consoleId)
      if (job.cancelRequested) {
        job.state.state = 'cancelled'
        if (job.state.statements[0]) job.state.statements[0].outcome = { kind: 'error', code: 'cancelled', message: 'Query cancelled' }
        for (let index = 1; index < job.state.statements.length; index++) job.state.statements[index]!.outcome = { kind: 'skipped' }
        this.post(job)
        return
      }
      let stopped: boolean = job.cancelRequested
      for (let index = 0; index < statements.length; index++) {
        if (stopped) {
          job.state.statements[index]!.outcome = { kind: 'skipped' }
          this.post(job)
          continue
        }
        job.state.currentIndex = index
        const statement = statements[index]!
        const started = this.clock.now()
        try {
          if (job.cancelRequested) throw Object.assign(new Error('Query cancelled'), { code: 'cancelled' })
          const raw = await consoleSession.session.execute(statement.text, { maxRows })
          const elapsedMs = Math.max(0, this.clock.now() - started)
          let outcome: StatementResult['outcome']
          if (raw.kind === 'rows') {
            const resultId = this.results.add(raw.columns, raw.rows, { truncated: raw.truncated, sourceSql: statement.text })
            this.resultDrivers.set(resultId, consoleSession.driver)
            this.keepResult(job, resultId)
            outcome = { kind: 'rows', resultId, columns: raw.columns, rowCount: raw.rows.length, truncated: raw.truncated }
          } else if (raw.kind === 'update') outcome = { kind: 'update', affected: raw.affected }
          else outcome = { kind: 'ok' }
          job.state.statements[index]!.elapsedMs = elapsedMs
          job.state.statements[index]!.outcome = outcome
        } catch (error) {
          const info = describeDriverError(consoleSession.driver, error)
          const cancelled = job.cancelRequested || info.code === 'cancelled' || (error as { code?: string } | null)?.code === 'cancelled'
          const message = error instanceof Error ? error.message.replace(/^\[cancelled\]\s*/i, '') : info.message
          const position = info.position === undefined ? undefined : info.position + statement.start
          job.state.statements[index]!.elapsedMs = Math.max(0, this.clock.now() - started)
          job.state.statements[index]!.outcome = {
            kind: 'error',
            code: cancelled ? 'cancelled' : info.code,
            message: cancelled && !message ? 'Query cancelled' : message,
            ...(position !== undefined ? { position } : {})
          }
          stopped = true
          job.state.state = cancelled ? 'cancelled' : 'error'
        }
        this.post(job)
        if (stopped) {
          for (let skipped = index + 1; skipped < statements.length; skipped++) {
            job.state.statements[skipped]!.outcome = { kind: 'skipped' }
          }
          break
        }
      }
      if (job.state.state === 'running') job.state.state = 'done'
      this.post(job)
    } catch (error) {
      const parsed = parseAppError(error)
      const statement = job.state.statements[0]
      if (statement && statement.outcome === null) statement.outcome = { kind: 'error', code: parsed.code, message: parsed.message }
      for (const later of job.state.statements) if (later.outcome === null) later.outcome = { kind: 'skipped' }
      job.state.state = 'error'
      this.post(job)
    } finally {
      this.activeConsoles.delete(job.state.consoleId)
      this.sessions.markConsoleIdle(job.state.consoleId)
      job.session = undefined
      job.timer = this.clock.setTimeout(() => this.jobs.delete(job.state.jobId), 10 * 60 * 1000)
    }
  }

  status(jobId: string): JobState {
    const job = this.jobs.get(jobId)
    if (!job) throw appError('stale', `Job ${jobId} is no longer available`)
    return job.state
  }

  quoteIdentForResult(resultId: string): ((name: string) => string) | undefined {
    for (const [id] of this.resultDrivers) if (!this.results.has(id)) this.resultDrivers.delete(id)
    const driver = this.resultDrivers.get(resultId)
    return driver?.quoteIdent.bind(driver)
  }

  forgetResult(resultId: string): void {
    this.resultDrivers.delete(resultId)
  }

  async cancel(jobId: string): Promise<void> {
    const job = this.jobs.get(jobId)
    if (!job) throw appError('stale', `Job ${jobId} is no longer available`)
    if (job.state.state !== 'running') return
    job.cancelRequested = true
    if (job.session) {
      try { await job.session.cancel() } catch { /* the execute result determines the final state */ }
    }
  }

  async closeAll(): Promise<void> {
    await Promise.all([...this.jobs.values()].filter(job => job.state.state === 'running').map(job => this.cancel(job.state.jobId)))
    for (const job of this.jobs.values()) if (job.timer !== undefined) this.clock.clearTimeout(job.timer)
    this.jobs.clear()
    this.activeConsoles.clear()
    this.resultDrivers.clear()
  }
}
