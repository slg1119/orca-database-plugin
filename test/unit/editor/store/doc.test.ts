import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mockEditorHost } from 'orca/testing'
import type { ConnectionConfig } from '../../../../src/shared/model.ts'
import { emptyDoc, serializeOrcadb } from '../../../../src/shared/orcadb.ts'
import {
  changeAndFlushDocSession,
  decodeDoc,
  encodeDoc,
  formatDocFlushError,
  mergeDoc,
  type DocValue,
  type FlushableDocSessionLike,
} from '../../../../src/editor/store/doc-model.ts'

const connection: ConnectionConfig = {
  id: 'c-12345678', name: 'local', driver: 'postgres', host: 'localhost', port: 5432, database: 'app'
}

test('workspace changes flush to Orca immediately after updating its session', async () => {
  const host = mockEditorHost({ text: serializeOrcadb(emptyDoc()) })
  let disposeSession = () => {}
  try {
    const documentApi = host.orca.document
    assert.ok(documentApi)
    const hostSession = await documentApi.session<DocValue>({ decode: decodeDoc, encode: encodeDoc, merge: mergeDoc })
    disposeSession = () => hostSession.dispose()
    const calls: string[] = []
    let flushed: Promise<void> | undefined
    const session = wrapSession(hostSession, {
      change: value => { calls.push('change'); hostSession.change(value) },
      flush: () => { calls.push('flush'); flushed = hostSession.flush(); return flushed },
    })
    const nextDoc = { ...emptyDoc(), connections: [connection] }
    const nextValue = decodeDoc({ kind: 'text', text: serializeOrcadb(nextDoc) })
    assert.ok(nextValue.parsed)

    changeAndFlushDocSession(session, nextValue, { onError: () => {} })

    assert.deepEqual(calls, ['change', 'flush'])
    await flushed
    assert.equal(host.edits.length, 1)
    assert.equal(host.text, serializeOrcadb(nextDoc))
  } finally {
    disposeSession()
    host.dispose()
  }
})

test('a rejected workspace flush is shown with its Orca error code', async () => {
  const host = mockEditorHost({ text: serializeOrcadb(emptyDoc()) })
  const failure = Object.assign(new Error('The editor cannot write this file'), { code: 'not_permitted' })
  let disposeSession = () => {}
  try {
    const documentApi = host.orca.document
    assert.ok(documentApi)
    const hostSession = await documentApi.session<DocValue>({ decode: decodeDoc, encode: encodeDoc, merge: mergeDoc })
    disposeSession = () => hostSession.dispose()
    const session = wrapSession(hostSession, { flush: () => Promise.reject(failure) })
    const nextValue = decodeDoc({ kind: 'text', text: serializeOrcadb({ ...emptyDoc(), connections: [connection] }) })
    const errors: string[] = []

    changeAndFlushDocSession(session, nextValue, { onError: error => { errors.push(formatDocFlushError(error)) } })
    await new Promise(resolve => setImmediate(resolve))

    assert.deepEqual(errors, ['Could not sync workspace changes to Orca (not_permitted): The editor cannot write this file'])
  } finally {
    disposeSession()
    host.dispose()
  }
})

function wrapSession<T>(
  session: FlushableDocSessionLike<T>,
  overrides: Partial<Pick<FlushableDocSessionLike<T>, 'change' | 'flush'>>,
): FlushableDocSessionLike<T> {
  return {
    get value() { return session.value },
    get readOnly() { return session.readOnly },
    change: overrides.change ?? (value => session.change(value)),
    flush: overrides.flush ?? (() => session.flush()),
    onReplace: handler => session.onReplace(handler),
  }
}
