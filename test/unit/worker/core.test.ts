import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mockHost, mountWorker } from 'orca/testing'
import type { OrcaWorkerApi } from 'orca/worker'
import type { ConnectionConfig } from '../../../src/shared/model.ts'
import type { JobState } from '../../../src/shared/protocol.ts'
import { LIMITS, parseAppError } from '../../../src/shared/protocol.ts'
import { createCredentials } from '../../../src/worker/credentials.ts'
import { registerDriverForTests } from '../../../src/worker/drivers/index.ts'
import type { SessionClock } from '../../../src/worker/sessions.ts'
import { SessionManager } from '../../../src/worker/sessions.ts'
import * as worker from '../../../src/worker/index.ts'
import { FakeDriver, fakeConnection } from './fake-driver.ts'

let driver = new FakeDriver()

async function mount(options: Parameters<typeof mockHost>[0] = {}) {
  driver = new FakeDriver()
  registerDriverForTests('postgres', driver)
  return mountWorker(worker, { host: mockHost(options) })
}

async function finish(mounted: Awaited<ReturnType<typeof mount>>): Promise<void> {
  await mounted.deactivate()
}

async function waitForJob(mounted: Awaited<ReturnType<typeof mount>>, jobId: string) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const state = await mounted.request('query.status', { jobId })
    if (state.state !== 'running') return state
    await new Promise(resolve => setTimeout(resolve, 1))
  }
  throw new Error(`Job ${jobId} did not finish`)
}

test('query start posts full job updates to the requesting panel and status returns the final state', async () => {
  const mounted = await mount()
  try {
    const { jobId } = await mounted.request('query.start', {
      conn: fakeConnection, consoleId: 'console-1', sql: 'SELECT 1; SELECT 2;', maxRows: 100, confirmed: false
    }, { panel: 'orcadb' })
    const state = await waitForJob(mounted, jobId)
    assert.equal(state.state, 'done')
    assert.equal(state.statements.length, 2)
    assert.deepEqual(state.statements.map(item => item.outcome?.kind), ['rows', 'rows'])
    const updates = mounted.posts.filter(post => post.event === 'query.update')
    assert.ok(updates.length >= 2)
    assert.ok(updates.every(post => typeof post.panel === 'string' && post.panel.length > 0))
    assert.equal((await mounted.request('app.ping')).ok, true)
  } finally {
    await finish(mounted)
  }
})

test('query jobs reject scripts above 500 statements before execution', async () => {
  const mounted = await mount()
  const sql = Array.from({ length: 501 }, () => 'SELECT 1').join(';')
  try {
    await assert.rejects(
      mounted.request('query.start', {
        conn: fakeConnection, consoleId: 'too-many', sql, maxRows: 100, confirmed: true
      }),
      error => {
        const parsed = parseAppError(error)
        assert.equal(parsed.code, 'invalid')
        assert.match(parsed.message, /Scripts are limited to 500 statements/)
        return true
      }
    )
    assert.deepEqual(driver.calls, [])
  } finally {
    await finish(mounted)
  }
})

test('statement SQL previews sent in job states are capped at 200 characters', async () => {
  const mounted = await mount()
  try {
    const sql = `SELECT ${'x'.repeat(250)}`
    const { jobId } = await mounted.request('query.start', {
      conn: fakeConnection, consoleId: 'preview', sql, maxRows: 100, confirmed: true
    })
    const state = await waitForJob(mounted, jobId)
    assert.equal(state.statements[0]?.sql.length, 200)
    const updates = mounted.posts.filter(post => post.event === 'query.update')
    assert.ok(updates.every(post => (post.payload as JobState).statements.every(statement => statement.sql.length <= 200)))
  } finally {
    await finish(mounted)
  }
})

test('conn.test closes its temporary session and console schema changes stay on that console', async () => {
  const mounted = await mount()
  try {
    const tested = await mounted.request('conn.test', { conn: fakeConnection })
    assert.equal(tested.serverVersion, 'PostgreSQL fake 1.0')
    assert.equal(driver.sessions[0]?.closed, true)
    assert.deepEqual(await mounted.request('console.open', { conn: fakeConnection, consoleId: 'schema-console' }), { currentSchema: 'public' })
    assert.deepEqual(await mounted.request('console.setSchema', { conn: fakeConnection, consoleId: 'schema-console', schema: 'billing' }), { currentSchema: 'billing' })
    await mounted.request('console.close', { consoleId: 'schema-console' })
    assert.equal(driver.sessions[1]?.closed, true)
  } finally {
    await finish(mounted)
  }
})

test('readOnly connections block writes and dangerous queries require confirmation', async () => {
  const mounted = await mount()
  try {
    await assert.rejects(
      mounted.request('query.start', {
        conn: { ...fakeConnection, readOnly: true }, consoleId: 'readonly', sql: 'INSERT INTO users VALUES (1)', maxRows: 100, confirmed: true
      }),
      error => parseAppError(error).code === 'read_only'
    )
    await assert.rejects(
      mounted.request('query.start', {
        conn: fakeConnection, consoleId: 'confirm', sql: 'DROP TABLE users', maxRows: 100, confirmed: false
      }),
      error => parseAppError(error).code === 'confirm_required'
    )
    const { jobId } = await mounted.request('query.start', {
      conn: fakeConnection, consoleId: 'confirm', sql: 'DROP TABLE users', maxRows: 100, confirmed: true
    })
    assert.equal((await waitForJob(mounted, jobId)).state, 'done')
  } finally {
    await finish(mounted)
  }
})

test('one job runs per console, cancellation marks the active statement and later statements skipped', async () => {
  const mounted = await mount()
  driver.setOptions({ blockSql: 'BLOCK' })
  try {
    const { jobId } = await mounted.request('query.start', {
      conn: fakeConnection, consoleId: 'busy', sql: 'BLOCK; SELECT 2;', maxRows: 100, confirmed: true
    })
    await new Promise(resolve => setTimeout(resolve, 0))
    await assert.rejects(
      mounted.request('query.start', {
        conn: fakeConnection, consoleId: 'busy', sql: 'SELECT 3', maxRows: 100, confirmed: true
      }),
      error => parseAppError(error).code === 'conflict'
    )
    await mounted.request('query.cancel', { jobId })
    const state = await waitForJob(mounted, jobId)
    assert.equal(state.state, 'cancelled')
    assert.equal(state.statements[0]?.outcome?.kind, 'error')
    assert.equal(state.statements[0]?.outcome?.kind === 'error' ? state.statements[0].outcome.code : '', 'cancelled')
    assert.deepEqual(state.statements[1]?.outcome, { kind: 'skipped' })
  } finally {
    await finish(mounted)
  }
})

test('the first statement error stops execution and marks the remaining statements skipped', async () => {
  const mounted = await mount()
  const sql = 'SELECT 0; FAIL; SELECT 3;'
  try {
    const { jobId } = await mounted.request('query.start', {
      conn: fakeConnection, consoleId: 'error', sql, maxRows: 100, confirmed: true
    })
    const state = await waitForJob(mounted, jobId)
    assert.equal(state.state, 'error')
    assert.deepEqual(driver.calls.map(call => call.sql), ['SELECT 0', 'FAIL'])
    assert.deepEqual(state.statements.map(item => item.outcome?.kind), ['rows', 'error', 'skipped'])
    const error = state.statements[1]?.outcome
    assert.equal(error?.kind === 'error' ? error.position : undefined, sql.indexOf('FAIL') + 2)
  } finally {
    await finish(mounted)
  }
})

test('result page, cell, release and stale ids use ResultStore', async () => {
  const mounted = await mount()
  try {
    const { jobId } = await mounted.request('query.start', {
      conn: fakeConnection, consoleId: 'results', sql: 'SELECT 1', maxRows: 100, confirmed: true
    })
    const state = await waitForJob(mounted, jobId)
    const outcome = state.statements[0]?.outcome
    assert.equal(outcome?.kind, 'rows')
    if (outcome?.kind !== 'rows') return
    assert.deepEqual(await mounted.request('result.page', { resultId: outcome.resultId, offset: 0, limit: 1 }), {
      rows: [[1, 'one']], totalRows: 2, filteredRows: 2
    })
    assert.deepEqual(await mounted.request('result.cell', { resultId: outcome.resultId, row: 1, col: 1 }), { value: 'two', kind: 'text' })
    await mounted.request('result.release', { resultId: outcome.resultId })
    await assert.rejects(mounted.request('result.page', { resultId: outcome.resultId, offset: 0, limit: 1 }), error => parseAppError(error).code === 'stale')
  } finally {
    await finish(mounted)
  }
})

test('table paging maps sort and filters by column name, and count falls back to planner estimates', async () => {
  const mounted = await mount()
  driver.setOptions({ tableRows: [[1, 'one'], [2, 'two']], countError: new Error('slow count'), estimate: 87 })
  try {
    const page = await mounted.request('table.page' as never, {
      conn: fakeConnection,
      schema: 'public', table: 'users', offset: 0, limit: 1,
      sort: [{ column: 'label', dir: 'desc' }],
      filter: { columns: { label: '=one', unknown: 'ignored' }, search: 'one' }
    } as never) as { rows: unknown[][]; hasMore: boolean }
    assert.deepEqual(page.rows, [[1, 'one']])
    assert.equal(page.hasMore, true)
    assert.deepEqual(driver.pageQueries[0]?.sort, [
      { column: 'label', dir: 'desc' },
      { column: 'id', dir: 'asc' }
    ])
    assert.deepEqual(driver.pageQueries[0]?.filters, [{ column: 'label', filter: { op: 'eq', value: 'one' } }])
    assert.deepEqual(await mounted.request('table.cell', {
      conn: fakeConnection, schema: 'public', table: 'users', key: { offset: 0 }, column: 'label'
    }), { value: 'one', kind: 'text' })
    assert.deepEqual(driver.pageQueries[1]?.sort, [{ column: 'id', dir: 'asc' }])
    assert.deepEqual(await mounted.request('table.count', { conn: fakeConnection, schema: 'public', table: 'users' }), { count: 87, exact: false })
  } finally {
    await finish(mounted)
  }
})

test('table pages stay within the bridge budget and report rows cut for size', async () => {
  const mounted = await mount()
  const columns = Array.from({ length: 200 }, (_, index) => ({ name: `wide_${index}`, type: 'text' }))
  driver.columns.splice(0, driver.columns.length, ...columns)
  driver.setOptions({ tableRows: Array.from({ length: 10 }, () => columns.map(() => 'x'.repeat(1_100))) })
  try {
    const page = await mounted.request('table.page', {
      conn: fakeConnection, schema: 'public', table: 'wide', offset: 0, limit: 10
    })
    assert.ok(Buffer.byteLength(JSON.stringify(page)) <= LIMITS.answerBudgetBytes)
    assert.ok(page.rows.length >= 1)
    assert.ok(page.rows.length < 10)
    assert.equal(page.hasMore, true)
  } finally {
    await finish(mounted)
  }
})

test('metadata completion stops before a whole table would exceed the bridge budget', async () => {
  const mounted = await mount()
  const columnNames = Array.from({ length: 20 }, (_, index) => `column_${index}_${'x'.repeat(450)}`)
  const completion = Object.fromEntries(Array.from({ length: 120 }, (_, index) => [
    `table_${String(index).padStart(3, '0')}`,
    columnNames
  ]))
  driver.setOptions({ completion: { public: completion } })
  try {
    const answer = await mounted.request('meta.completion', { conn: fakeConnection })
    assert.ok(Buffer.byteLength(JSON.stringify(answer)) <= LIMITS.answerBudgetBytes)
    const tables = answer.schemas.public ?? {}
    const names = Object.keys(tables)
    assert.ok(names.length > 0)
    assert.ok(names.length < Object.keys(completion).length)
    assert.deepEqual(names, Object.keys(completion).slice(0, names.length))
    assert.deepEqual(tables[names.at(-1)!], columnNames)
    assert.equal(Object.hasOwn(answer, 'truncated'), false)
  } finally {
    await finish(mounted)
  }
})

test('result exports are available in bounded chunks', async () => {
  const mounted = await mount()
  driver.setOptions({ rowsBySql: { EXPORT: Array.from({ length: 120 }, (_, index) => [index, 'x'.repeat(10_000)]) } })
  try {
    const { jobId } = await mounted.request('query.start', {
      conn: fakeConnection, consoleId: 'export', sql: 'EXPORT', maxRows: 500, confirmed: true
    })
    const state = await waitForJob(mounted, jobId)
    const result = state.statements[0]?.outcome
    assert.equal(result?.kind, 'rows')
    if (result?.kind !== 'rows') return
    const started = await mounted.request('export.start', {
      source: { resultId: result.resultId }, format: 'csv'
    })
    assert.ok(started.chunks > 1)
    const content = (await Promise.all(Array.from({ length: started.chunks }, (_, index) =>
      mounted.request('export.chunk', { exportId: started.exportId, index })
    ))).map(chunk => chunk.data).join('')
    assert.equal(Buffer.byteLength(content), started.bytes)
    assert.match(content, /label/)
    assert.match(content, /x{1000}/)
  } finally {
    await finish(mounted)
  }
})

test('table exports stop paging when the output budget is reached', async () => {
  const mounted = await mount()
  driver.setOptions({
    tableRowCount: 100_000,
    tableRowFactory: index => [index, 'x'.repeat(1_500)]
  })
  try {
    const started = await mounted.request('export.start', {
      source: { conn: fakeConnection, schema: 'public', table: 'users' },
      format: 'csv',
      sort: [{ column: 'label', dir: 'desc' }],
      filter: { columns: { label: '>0' } }
    })
    assert.equal(started.truncated, true)
    assert.ok(started.rows < 100_000)
    assert.ok(driver.pageQueries.length < 100)
    assert.ok(driver.pageQueries.every(query => query.limit <= 1_000))
    assert.deepEqual(driver.pageQueries[0]?.sort, [
      { column: 'label', dir: 'desc' },
      { column: 'id', dir: 'asc' }
    ])
    assert.deepEqual(driver.pageQueries[0]?.filters, [{ column: 'label', filter: { op: 'gt', value: '0' } }])
  } finally {
    await finish(mounted)
  }
})

test('missing database passwords request one and stored session passwords report auth failures', async () => {
  const mounted = await mount()
  driver.setOptions({ openError: Object.assign(new Error('password authentication failed'), { code: 'auth_failed' }) })
  try {
    await assert.rejects(mounted.request('conn.test', { conn: fakeConnection }), error => parseAppError(error).code === 'needs_password')
    await mounted.request('conn.saveLocal', { connId: fakeConnection.id, local: { user: 'alice' }, secrets: {} })
    await mounted.request('conn.setSessionPassword', { connId: fakeConnection.id, password: 'wrong', save: false })
    await assert.rejects(mounted.request('conn.test', { conn: fakeConnection }), error => parseAppError(error).code === 'auth_failed')
  } finally {
    await finish(mounted)
  }
})

test('an auth failure with no database user asks for the user instead of a password', async () => {
  const mounted = await mount()
  driver.setOptions({ openError: Object.assign(new Error('password authentication failed for user "me"'), { code: 'auth_failed' }) })
  try {
    await mounted.request('conn.setSessionPassword', { connId: fakeConnection.id, password: 'secret', save: false })
    await assert.rejects(mounted.request('conn.test', { conn: fakeConnection }), error => {
      const parsed = parseAppError(error)
      return parsed.code === 'invalid' && parsed.message.startsWith('The database user is not set on this machine')
    })
    await mounted.request('conn.saveLocal', { connId: fakeConnection.id, local: { user: 'alice' }, secrets: {} })
    await assert.rejects(mounted.request('conn.test', { conn: fakeConnection }), error => parseAppError(error).code === 'auth_failed')
  } finally {
    await finish(mounted)
  }
})

test('saving locals persists secret indicators and forget removes local, console, history and secret values', async () => {
  driver = new FakeDriver()
  registerDriverForTests('postgres', driver)
  const host = mockHost({
    storage: { 'consoles:c-test': [{ id: 'console-1' }], 'history:c-test': [{ sql: 'select 1' }] },
    results: { 'secrets.protection': { status: 'os-keyring' } }
  })
  const mounted = await mountWorker(worker, { host })
  try {
    await mounted.request('conn.saveLocal', {
      connId: 'c-test', local: { user: 'alice', ssh: { auth: 'password', user: 'bastion' } },
      secrets: { password: 'db-secret', sshPassword: 'ssh-secret', sshPassphrase: 'key-secret' }
    })
    assert.deepEqual(await mounted.request('conn.getLocal', { connId: 'c-test' }), {
      local: { user: 'alice', ssh: { auth: 'password', user: 'bastion' } },
      hasPassword: true, hasSshPassword: true, hasSshPassphrase: true, secretsProtection: 'os-keyring'
    })
    await mounted.request('conn.forget', { connId: 'c-test' })
    assert.deepEqual(host.data().storage, {})
    assert.deepEqual(host.data().secrets, {})
  } finally {
    await finish(mounted)
  }
})

class FakeClock implements SessionClock {
  private time = 0
  private next = 1
  private tasks = new Map<number, { due: number; callback: () => void }>()

  now(): number { return this.time }
  setTimeout(callback: () => void, delayMs: number): number {
    const id = this.next++
    this.tasks.set(id, { due: this.time + delayMs, callback })
    return id
  }
  clearTimeout(handle: unknown): void { this.tasks.delete(handle as number) }

  async advance(milliseconds: number): Promise<void> {
    const target = this.time + milliseconds
    while (true) {
      const next = [...this.tasks.entries()].sort((a, b) => a[1].due - b[1].due)[0]
      if (!next || next[1].due > target) break
      this.time = next[1].due
      this.tasks.delete(next[0])
      next[1].callback()
      await new Promise(resolve => setImmediate(resolve))
    }
    this.time = target
  }
}

function bareWorkerApi(): OrcaWorkerApi {
  const values: Record<string, unknown> = {}
  const secrets: Record<string, string> = {}
  return {
    storage: {
      get: async (key: string) => values[key] as never ?? null,
      set: async (key: string, value: import('orca').JsonValue) => { values[key] = value },
      delete: async (key: string) => { delete values[key] },
      keys: async () => Object.keys(values),
      onDidChange: () => ({ dispose() {} })
    },
    secrets: {
      get: async (key: string) => secrets[key] ?? null,
      set: async (key: string, value: string) => { secrets[key] = value },
      delete: async (key: string) => { delete secrets[key] }
    },
    host: { has: () => false, call: async () => ({ status: 'unavailable' }) },
    panels: { post: () => {}, handle: () => ({ dispose() {} }) },
    api: { major: 1, minor: 10 },
    commands: { register: () => ({ dispose() {} }) },
    events: { on: () => ({ dispose() {} }) },
    hooks: { on: () => ({ dispose() {} }) },
    settings: { get: async () => ({}), set: async () => {}, onDidChange: () => ({ dispose() {} }) },
    grantedCapabilities: [],
    log: () => {}
  } as unknown as OrcaWorkerApi
}

test('meta and console idle sessions close on the injected clock; a timed out console reopens', async () => {
  const orca = bareWorkerApi()
  const clock = new FakeClock()
  const manager = new SessionManager(orca, { credentials: createCredentials(orca), clock })
  registerDriverForTests('postgres', driver)
  try {
    await manager.withMeta(fakeConnection, async () => undefined)
    const meta = driver.sessions[0]!
    await clock.advance(10 * 60 * 1000)
    assert.equal(meta.closed, true)

    const first = await manager.console(fakeConnection, 'timed-console')
    manager.markConsoleIdle('timed-console')
    await clock.advance(30 * 60 * 1000)
    assert.equal(first.session.closed, true)
    const second = await manager.console(fakeConnection, 'timed-console')
    assert.equal(second.reopened, true)
  } finally {
    await manager.closeAll()
  }
})

test('SSH tunnels are shared by sessions, close with their final session and reject changed host keys', async () => {
  driver = new FakeDriver()
  registerDriverForTests('postgres', driver)
  const orca = bareWorkerApi()
  const credentials = createCredentials(orca)
  const conn: ConnectionConfig = {
    ...fakeConnection,
    ssh: { host: 'bastion.example', port: 22 }
  }
  await orca.storage.set(`conn:${conn.id}:local`, { user: 'dbx', ssh: { user: 'tunnel', auth: 'password' } })
  let currentFingerprint = 'SHA256:first-key'
  let closes = 0
  let opens = 0
  const manager = new SessionManager(orca, {
    credentials,
    openTunnel: async spec => {
      opens++
      await spec.onHostKey(currentFingerprint)
      return { localPort: 45_678, close: async () => { closes++ } }
    }
  })
  try {
    const first = await manager.openTransient(conn)
    const second = await manager.openTransient(conn)
    assert.equal(opens, 1)
    assert.equal(driver.targets[0]?.host, '127.0.0.1')
    assert.equal(driver.targets[0]?.port, 45_678)
    await first.session.close()
    assert.equal(closes, 0)
    await second.session.close()
    assert.equal(closes, 1)

    currentFingerprint = 'SHA256:changed-key'
    await assert.rejects(manager.openTransient(conn), error => {
      const parsed = parseAppError(error)
      return parsed.code === 'ssh' && parsed.message.includes('host key changed')
    })
  } finally {
    await manager.closeAll()
  }
})

test('a changed shared connection config closes its existing meta sessions before reuse', async () => {
  const mounted = await mount()
  try {
    await mounted.request('meta.schemas', { conn: fakeConnection })
    const firstSession = driver.sessions[0]!
    await mounted.request('meta.schemas', { conn: { ...fakeConnection, host: 'db-new.example' } })
    assert.equal(firstSession.closed, true)
    assert.equal(driver.targets[1]?.host, 'db-new.example')
  } finally {
    await finish(mounted)
  }
})

test('a MongoDB connection given only as a connection string resolves without a host', async () => {
  const orca = bareWorkerApi()
  const manager = new SessionManager(orca, { credentials: createCredentials(orca) })
  const conn = {
    id: 'c-mongo-uri', name: 'Mongo URI', driver: 'mongodb', host: '', port: 27017,
    mongodb: { connectionString: 'mongodb://db.example:27017/app' }
  } as ConnectionConfig
  const target = await manager.resolveTarget(conn, 'test')
  assert.equal(target.host, '')
  await assert.rejects(manager.resolveTarget({ ...conn, mongodb: {} } as ConnectionConfig, 'test'), /incomplete/)
})
