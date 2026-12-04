import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  bindConsoleFlushTriggers,
  consolePersistenceDelayMs,
  createConsolePersistence,
  runAfterConsolePersistence,
  restoreConsole,
  type ConsoleRecord,
  type ConsoleMirror,
  type ConsoleStorage,
} from '../../../../src/editor/console/persistence.ts'

class MemoryStorage implements ConsoleStorage {
  values = new Map<string, unknown>()
  async get(key: string) { return this.values.get(key) ?? null }
  async set(key: string, value: unknown) { this.values.set(key, value) }
}

class MemoryMirror implements ConsoleMirror {
  values = new Map<string, string>()
  getItem(key: string) { return this.values.get(key) ?? null }
  setItem(key: string, value: string) { this.values.set(key, value) }
}

test('restoreConsole finds a console by id and ignores malformed records', async () => {
  const storage = new MemoryStorage()
  const saved: ConsoleRecord = { id: 'console-1', title: 'SQL', sql: 'SELECT 1', schema: 'public' }
  storage.values.set('consoles:conn-1', [{ id: '', sql: 1 }, saved])
  assert.deepEqual(await restoreConsole(storage, 'conn-1', 'console-1', null), saved)
  assert.equal(await restoreConsole(storage, 'conn-1', 'missing', null), null)
})

test('console persistence debounces writes and flushes the newest console state', async () => {
  const storage = new MemoryStorage()
  const persistence = createConsolePersistence(storage, 'conn-1', 'console-1', 20, null)
  persistence.schedule({ id: 'console-1', title: 'SQL', sql: 'SELECT 1', schema: null })
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(storage.values.has('consoles:conn-1'), false)
  persistence.schedule({ id: 'console-1', title: 'SQL', sql: 'SELECT 2', schema: 'public' })
  assert.equal(storage.values.has('consoles:conn-1'), false)
  await new Promise((resolve) => setTimeout(resolve, 30))
  const saved = storage.values.get('consoles:conn-1') as ConsoleRecord[]
  assert.deepEqual(saved.map(({ id, title, sql, schema }) => ({ id, title, sql, schema })), [
    { id: 'console-1', title: 'SQL', sql: 'SELECT 2', schema: 'public' },
  ])
  assert.equal(typeof saved[0]?.updatedAt, 'number')
  persistence.dispose()
})

test('console persistence mirrors edits synchronously before the debounced Orca write', () => {
  const storage = new MemoryStorage()
  const mirror = new MemoryMirror()
  const persistence = createConsolePersistence(storage, 'conn-1', 'console-1', 100, mirror, () => 1234)
  persistence.writeMirror({ id: 'console-1', title: 'SQL', sql: 'SELECT newest', schema: null })
  assert.deepEqual(JSON.parse(mirror.getItem('db-explorer:console:conn-1:console-1') ?? 'null'), {
    id: 'console-1', title: 'SQL', sql: 'SELECT newest', schema: null, updatedAt: 1234,
  })
  assert.equal(storage.values.has('consoles:conn-1'), false)
  persistence.dispose()
})

test('console persistence reconciliation chooses the newest timestamp and updates the older store', async () => {
  const oldRecord: ConsoleRecord = { id: 'console-1', title: 'SQL', sql: 'SELECT old', schema: null, updatedAt: 100 }
  const newestMirror: ConsoleRecord = { ...oldRecord, sql: 'SELECT local', updatedAt: 200 }
  const storage = new MemoryStorage()
  const mirror = new MemoryMirror()
  storage.values.set('consoles:conn-1', [oldRecord])
  mirror.setItem('db-explorer:console:conn-1:console-1', JSON.stringify(newestMirror))
  assert.deepEqual(await restoreConsole(storage, 'conn-1', 'console-1', mirror), newestMirror)
  assert.deepEqual(storage.values.get('consoles:conn-1'), [newestMirror])

  const newestStored: ConsoleRecord = { ...oldRecord, sql: 'SELECT Orca', updatedAt: 300 }
  storage.values.set('consoles:conn-1', [newestStored])
  mirror.setItem('db-explorer:console:conn-1:console-1', JSON.stringify(newestMirror))
  assert.deepEqual(await restoreConsole(storage, 'conn-1', 'console-1', mirror), newestStored)
  assert.deepEqual(JSON.parse(mirror.getItem('db-explorer:console:conn-1:console-1') ?? 'null'), newestStored)
})

test('query start waits for the current console record to persist', async () => {
  const events: string[] = []
  const storage: ConsoleStorage = {
    async get() { return [] },
    async set() { events.push('storage.set') },
  }
  const persistence = createConsolePersistence(storage, 'conn-1', 'console-1', 100, null)
  const result = await runAfterConsolePersistence(
    persistence,
    { id: 'console-1', title: 'SQL', sql: 'SELECT just typed', schema: null },
    async () => { events.push('query.start'); return { jobId: 'job-1' } },
  )
  assert.deepEqual(events, ['storage.set', 'query.start'])
  assert.deepEqual(result, { jobId: 'job-1' })
  persistence.dispose()
})

test('console persistence flushes on page hide, hidden visibility, editor blur, and Orca editor flush', async () => {
  assert.equal(consolePersistenceDelayMs, 150)
  const pageTarget = new EventTarget()
  const editorTarget = new EventTarget()
  class VisibilityTarget extends EventTarget {
    visibilityState: DocumentVisibilityState = 'visible'
  }
  const visibilityTarget = new VisibilityTarget()
  let flushCount = 0
  const editorFlush: { current?: () => Promise<void> } = {}
  let editorFlushDisposed = false
  const triggers = bindConsoleFlushTriggers(
    async () => { flushCount++ },
    (handler) => {
      editorFlush.current = handler
      return { dispose: () => { editorFlushDisposed = true } }
    },
    pageTarget,
    visibilityTarget,
    editorTarget,
  )

  pageTarget.dispatchEvent(new Event('pagehide'))
  visibilityTarget.dispatchEvent(new Event('visibilitychange'))
  visibilityTarget.visibilityState = 'hidden'
  visibilityTarget.dispatchEvent(new Event('visibilitychange'))
  editorTarget.dispatchEvent(new Event('focusout'))
  await editorFlush.current?.()
  assert.equal(flushCount, 4)

  triggers.dispose()
  assert.equal(editorFlushDisposed, true)
  pageTarget.dispatchEvent(new Event('pagehide'))
  visibilityTarget.dispatchEvent(new Event('visibilitychange'))
  assert.equal(flushCount, 4)
})
