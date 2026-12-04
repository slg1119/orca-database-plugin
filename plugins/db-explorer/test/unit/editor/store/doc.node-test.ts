import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ConnectionConfig } from '../../../../src/shared/model.ts'
import { emptyDoc, serializeOrcadb } from '../../../../src/shared/orcadb.ts'
import { connectDocSession, docSyncError, updateDoc, type DocSession } from '../../../../src/editor/store/doc.ts'

const connection: ConnectionConfig = {
  id: 'c-12345678', name: 'local', driver: 'postgres', host: 'localhost', port: 5432, database: 'app'
}

test('updateDoc changes Orca then immediately flushes and surfaces host rejection', async () => {
  const initial = { raw: serializeOrcadb(emptyDoc()), parsed: emptyDoc(), error: null }
  const failure = Object.assign(new Error('The file changed outside the editor'), { code: 'conflict' })
  const calls: string[] = []
  const session: DocSession = {
    value: initial,
    readOnly: false,
    change() { calls.push('change') },
    flush() { calls.push('flush'); return Promise.reject(failure) },
    onReplace() { return { dispose() {} } },
  }
  connectDocSession(session)

  updateDoc(draft => ({ ...draft, connections: [...draft.connections, connection] }))
  await new Promise(resolve => setImmediate(resolve))

  assert.deepEqual(calls, ['change', 'flush'])
  assert.equal(docSyncError.value, 'Could not sync workspace changes to Orca (conflict): The file changed outside the editor')
})
