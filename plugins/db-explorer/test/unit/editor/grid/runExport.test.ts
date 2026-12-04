import assert from 'node:assert/strict'
import test from 'node:test'
import type { EditorServices } from '../../../../src/editor/services.ts'
import type { ConnectionConfig } from '../../../../src/shared/model.ts'
import { runExport } from '../../../../src/editor/export/runExport.ts'

const input = { source: { resultId: 'r-1' }, format: 'csv' as const }

function services(saveAs: EditorServices['saveAs']): EditorServices {
  return {
    request: async (name: string, params: { index?: number }) => {
      if (name === 'export.start') return { exportId: 'e-1', bytes: 11, chunks: 2, rows: 1, truncated: false }
      if (name === 'export.chunk') return { data: params.index === 0 ? 'hello ' : 'world' }
      throw new Error(`Unexpected request ${name}`)
    },
    onEvent: () => () => {},
    notify: () => {},
    confirm: async () => true,
    saveAs,
    withPassword: async <T>(_conn: ConnectionConfig, run: () => Promise<T>): Promise<T> => run(),
    copyText: () => true
  } as unknown as EditorServices
}

test('runExport assembles all chunks and saves in one activation', async () => {
  let saved = ''
  const run = await runExport(services(async options => {
    saved = options.data
    return { status: 'saved' }
  }), input, 'rows.csv')
  assert.deepEqual(run, { state: 'saved', rows: 1, truncated: false })
  assert.equal(saved, 'hello world')
})

test('runExport returns ready after activation expires and saves on a fresh click', async () => {
  let attempts = 0
  let saved = ''
  const run = await runExport(services(async options => {
    attempts++
    if (attempts === 1) throw Object.assign(new Error('activation expired'), { code: 'not_permitted' })
    saved = options.data
    return { status: 'saved' }
  }), input, 'rows.csv')
  assert.equal(run.state, 'ready')
  if (run.state !== 'ready') throw new Error('Expected a ready export')
  assert.deepEqual(await run.save(), { state: 'saved', rows: 1, truncated: false })
  assert.equal(saved, 'hello world')
})
