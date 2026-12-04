import assert from 'node:assert/strict'
import test from 'node:test'
import type { ConnectionConfig } from '../../../../src/shared/model.ts'
import type { TabState } from '../../../../src/editor/store/tabs.ts'
import { tabStorageKey, restoredTabs } from '../../../../src/editor/store/tab-persistence.ts'
import { buildTree, reduceTree, type TreeState } from '../../../../src/editor/explorer/tree-model.ts'
import { changeDriver, validateConnection } from '../../../../src/editor/connection/form-model.ts'
import { RpcError, rpcError } from '../../../../src/editor/rpc.ts'
import { runWithPassword } from '../../../../src/editor/dialogs/with-password.ts'
import { decodeDoc, encodeDoc, mergeDoc, subscribeDocSession } from '../../../../src/editor/store/doc-model.ts'

const connection: ConnectionConfig = {
  id: 'c-12345678', name: 'local', driver: 'postgres', host: 'localhost', port: 5432, database: 'app'
}

test('tab storage key hashes sorted connection ids independent of input order', () => {
  assert.equal(tabStorageKey(['b', 'a']), tabStorageKey(['a', 'b']))
  assert.match(tabStorageKey(['b', 'a']), /^tabs:[a-f0-9]{8}$/)
  assert.notEqual(tabStorageKey(['a']), tabStorageKey(['b']))
})

test('restored tabs drop entries whose connection no longer exists', () => {
  const saved: TabState[] = [
    { kind: 'console', id: 'c1', connId: 'alive', consoleId: 'k-12345678', title: 'Console' },
    { kind: 'ddl', id: 'd1', connId: 'gone', schema: 'public', name: 'users', objectKind: 'table', title: 'users' }
  ]
  assert.deepEqual(restoredTabs(saved, new Set(['alive'])), [saved[0]])
  assert.deepEqual(restoredTabs([{ kind: 'console', id: 'bad', connId: 'alive', title: 'Broken' }], new Set(['alive'])), [])
})

test('tree reducer opens nodes and caches loaded children', () => {
  const roots = buildTree([{ id: connection.id, conn: connection }])
  const first = reduceTree({}, { type: 'toggle', id: connection.id })
  assert.equal(first[connection.id]?.expanded, true)
  const loaded: TreeState = reduceTree(first, {
    type: 'loaded', id: connection.id, children: [{ id: 'schema:public', label: 'public', kind: 'schema' }]
  })
  assert.deepEqual(roots.map(node => node.id), [connection.id])
  assert.equal(loaded[connection.id]?.status, 'loaded')
  assert.equal(loaded[connection.id]?.children?.[0]?.label, 'public')
})

test('driver change follows the previous default port only', () => {
  assert.deepEqual(changeDriver({ ...connection }, 'mysql'), { ...connection, driver: 'mysql', port: 3306 })
  assert.equal(changeDriver({ ...connection, port: 5544 }, 'mysql').port, 5544)
})

test('connection validation reports required host, valid port and PostgreSQL database', () => {
  assert.deepEqual(validateConnection({ ...connection, name: '', host: '', port: 0, database: '' }), {
    name: 'Name is required', host: 'Host is required', port: 'Port must be an integer from 1 to 65535', database: 'Database is required'
  })
})

test('connection validation checks SSH endpoint only when tunneling is enabled', () => {
  const errors = validateConnection({ ...connection, ssh: { host: '', port: 0 } })
  assert.equal(errors.sshHost, 'SSH host is required')
  assert.equal(errors.sshPort, 'SSH port must be an integer from 1 to 65535')
  assert.deepEqual(validateConnection(connection), {})
})

test('rpc error parses worker tags into stable code and message', () => {
  const error = rpcError(new Error('[needs_password] enter it'))
  assert.ok(error instanceof RpcError)
  assert.equal(error.code, 'needs_password')
  assert.equal(error.message, 'enter it')
})

test('invalid document decode preserves raw text and encode leaves it untouched', () => {
  const raw = '{"format":2}'
  const invalid = decodeDoc({ kind: 'text', text: raw })
  assert.equal(invalid.error, 'format must be 1')
  assert.equal(encodeDoc(invalid).kind, 'text')
  assert.equal((encodeDoc(invalid) as { kind: 'text'; text: string }).text, raw)
  assert.equal(mergeDoc(decodeDoc({ kind: 'text', text: '{"format":1,"connections":[]}' }), invalid, decodeDoc({ kind: 'text', text: '{"format":1,"connections":[]}' })).raw, raw)
})

test('document session initialization subscribes without scheduling an edit', () => {
  const initial = decodeDoc({ kind: 'text', text: '{"format":1,"connections":[]}' })
  let changes = 0
  let replaced: ((value: typeof initial) => void) | undefined
  const session = {
    value: initial,
    readOnly: false,
    change() { changes += 1 },
    onReplace(handler: (value: typeof initial) => void) { replaced = handler; return { dispose() { replaced = undefined } } }
  }
  let received: typeof initial | undefined
  const subscription = subscribeDocSession(session, value => { received = value })
  assert.equal(received, initial)
  assert.equal(changes, 0)
  assert.ok(replaced)
  subscription.dispose()
  assert.equal(replaced, undefined)
})

test('password flow retries once and only prompts for tagged password errors', async () => {
  let calls = 0
  let asks = 0
  const result = await runWithPassword(
    connection,
    async () => {
      calls += 1
      if (calls === 1) throw new RpcError('needs_password', 'missing')
      return 'ok'
    },
    async () => { asks += 1; return { password: 'pw', save: true } },
    async (_conn, password, save) => { assert.equal(password, 'pw'); assert.equal(save, true) }
  )
  assert.equal(result, 'ok')
  assert.equal(calls, 2)
  assert.equal(asks, 1)
})
