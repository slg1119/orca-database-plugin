import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createConsolePersistence,
  restoreConsole,
  type ConsoleRecord,
  type ConsoleStorage,
} from '../../../../src/editor/console/persistence.ts'

class MemoryStorage implements ConsoleStorage {
  values = new Map<string, unknown>()
  async get(key: string) { return this.values.get(key) ?? null }
  async set(key: string, value: unknown) { this.values.set(key, value) }
}

test('restoreConsole finds a console by id and ignores malformed records', async () => {
  const storage = new MemoryStorage()
  const saved: ConsoleRecord = { id: 'console-1', title: 'SQL', sql: 'SELECT 1', schema: 'public' }
  storage.values.set('consoles:conn-1', [{ id: '', sql: 1 }, saved])
  assert.deepEqual(await restoreConsole(storage, 'conn-1', 'console-1'), saved)
  assert.equal(await restoreConsole(storage, 'conn-1', 'missing'), null)
})

test('console persistence debounces writes and flushes the newest console state', async () => {
  const storage = new MemoryStorage()
  const persistence = createConsolePersistence(storage, 'conn-1', 'console-1', 20)
  persistence.schedule({ id: 'console-1', title: 'SQL', sql: 'SELECT 1', schema: null })
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.equal(storage.values.has('consoles:conn-1'), false)
  persistence.schedule({ id: 'console-1', title: 'SQL', sql: 'SELECT 2', schema: 'public' })
  assert.equal(storage.values.has('consoles:conn-1'), false)
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.deepEqual(storage.values.get('consoles:conn-1'), [
    { id: 'console-1', title: 'SQL', sql: 'SELECT 2', schema: 'public' },
  ])
  persistence.dispose()
})
