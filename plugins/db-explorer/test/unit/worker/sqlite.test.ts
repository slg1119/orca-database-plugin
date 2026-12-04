import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { mockHost, mountWorker } from 'orca/testing'
import { test } from 'node:test'
import type { ConnectionConfig } from '../../../src/shared/model.ts'
import * as worker from '../../../src/worker/index.ts'

test('worker connects to a relative SQLite file and serves explorer, table, console and read-only requests', async t => {
  const workspaceRoot = mkdtempSync(join(tmpdir(), 'orca-db-explorer-sqlite-worker-'))
  const database = new DatabaseSync(join(workspaceRoot, 'shared.sqlite'))
  database.exec("CREATE TABLE records (id INTEGER PRIMARY KEY, label TEXT); INSERT INTO records VALUES (1, 'first'), (2, 'second')")
  database.close()
  t.after(() => rmSync(workspaceRoot, { recursive: true, force: true }))

  const host = mockHost({ results: {
    'workspace.readContext': { workspaceId: 'workspace', branch: 'main', displayName: 'Workspace', terminals: [] },
    'workspace.list': {
      workspaces: [{ id: 'workspace', kind: 'folder', name: 'Workspace', path: workspaceRoot, branch: null, hostId: 'local' }],
      truncated: false
    }
  } })
  const mounted = await mountWorker(worker, { host })
  const conn: ConnectionConfig = { id: 'sqlite-worker', name: 'Shared file', driver: 'sqlite', file: 'shared.sqlite' }
  try {
    const tested = await mounted.request('conn.test', { conn })
    assert.match(tested.serverVersion, /^SQLite /)
    assert.ok(tested.latencyMs >= 0)

    const schemas = await mounted.request('meta.schemas', { conn })
    assert.ok(schemas.schemas.some(schema => schema.name === 'main'))
    const objects = await mounted.request('meta.objects', { conn, schema: 'main' })
    assert.deepEqual(objects.tables.map(item => item.name), ['records'])
    const detail = await mounted.request('meta.columns', { conn, schema: 'main', table: 'records' })
    assert.deepEqual(detail.columns.map(column => column.name), ['id', 'label'])
    const ddl = await mounted.request('meta.ddl', { conn, schema: 'main', name: 'records', kind: 'table' })
    assert.match(ddl.ddl, /CREATE TABLE records/)
    const completion = await mounted.request('meta.completion', { conn })
    assert.deepEqual(completion.schemas.main?.records, ['id', 'label'])
    const page = await mounted.request('table.page', { conn, schema: 'main', table: 'records', offset: 1, limit: 1 })
    assert.deepEqual(page.rows, [[2, 'second']])
    assert.deepEqual(await mounted.request('table.count', { conn, schema: 'main', table: 'records' }), { count: 2, exact: true })
    const exported = await mounted.request('export.start', {
      source: { conn, schema: 'main', table: 'records' }, format: 'csv'
    })
    const exportChunk = await mounted.request('export.chunk', { exportId: exported.exportId, index: 0 })
    assert.match(exportChunk.data, /id,label\r\n1,first/)

    const consoleId = 'sqlite-console'
    await mounted.request('console.open', { conn, consoleId })
    const started = await mounted.request('query.start', {
      conn, consoleId, sql: "SELECT label FROM records WHERE id = 1; SELECT label FROM records WHERE id = 2",
      maxRows: 20, confirmed: true
    })
    let job = await mounted.request('query.status', { jobId: started.jobId })
    for (let attempt = 0; job.state === 'running' && attempt < 100; attempt++) {
      await new Promise<void>(resolve => setImmediate(resolve))
      job = await mounted.request('query.status', { jobId: started.jobId })
    }
    assert.equal(job.state, 'done')
    assert.equal(job.statements.length, 2)
    assert.equal(job.statements[0]?.outcome?.kind, 'rows')
    assert.equal(job.statements[1]?.outcome?.kind, 'rows')
    const firstResultId = (job.statements[0]?.outcome as { resultId?: string } | null)?.resultId
    assert.ok(firstResultId)
    assert.deepEqual((await mounted.request('result.page', { resultId: firstResultId!, offset: 0, limit: 10 })).rows, [['first']])

    await assert.rejects(mounted.request('query.start', {
      conn: { ...conn, readOnly: true }, consoleId: 'sqlite-read-only',
      sql: "INSERT INTO records VALUES (3, 'blocked')", maxRows: 20, confirmed: true
    }), /read_only|blocked/i)
    assert.deepEqual(host.callsOf('secrets.get'), [])
  } finally {
    await mounted.deactivate()
  }
})
