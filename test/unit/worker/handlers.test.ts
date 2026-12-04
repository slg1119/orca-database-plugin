import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mockHost, mountWorker } from 'orca/testing'
import * as worker from '../../../src/worker/index.ts'

test('app.ping reports the active worker version', async () => {
  const mounted = await mountWorker(worker)
  try {
    assert.deepEqual(await mounted.request('app.ping'), { ok: true, version: '0.1.0' })
  } finally {
    await mounted.deactivate()
  }
})

test('local settings and secrets are persisted and forgotten together', async () => {
  const host = mockHost({
    storage: {
      'consoles:c-1': [{ id: 'console-1' }],
      'history:c-1': [{ sql: 'select 1' }]
    }
  })
  const mounted = await mountWorker(worker, { host })
  try {
    await mounted.request('conn.saveLocal', {
      connId: 'c-1',
      local: { user: 'alice', ssh: { auth: 'password', user: 'bastion' } },
      secrets: { password: 'db-secret', sshPassword: 'ssh-secret', sshPassphrase: 'key-secret' }
    })
    assert.deepEqual(await mounted.request('conn.getLocal', { connId: 'c-1' }), {
      local: { user: 'alice', ssh: { auth: 'password', user: 'bastion' } },
      hasPassword: true,
      hasSshPassword: true,
      hasSshPassphrase: true,
      secretsProtection: 'os-keyring'
    })

    await mounted.request('conn.forget', { connId: 'c-1' })
    assert.deepEqual(mounted.host.data().storage, {})
    assert.deepEqual(mounted.host.data().secrets, {})
  } finally {
    await mounted.deactivate()
  }
})
