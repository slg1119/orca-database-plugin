import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mockHost, mountWorker } from 'orca/testing'
import * as worker from '../../../src/worker/index.ts'

test('app.ping reports the active worker version', async () => {
  const mounted = await mountWorker(worker)
  try {
    assert.deepEqual(await mounted.request('app.ping'), { ok: true, version: '1.0.0' })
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

test('conn.saveLocal keeps only typed local override fields in plain storage', async () => {
  const host = mockHost()
  const mounted = await mountWorker(worker, { host })
  try {
    await mounted.request('conn.saveLocal' as never, {
      connId: 'unsafe',
      local: {
        user: 'alice',
        password: 'database-secret',
        tls: { caFile: '/ca.pem', walletDir: '/wallet', password: 'tls-secret', unknown: true },
        ssh: { user: 'jump', auth: 'password', keyFile: '~/.ssh/id', password: 'ssh-secret', passphrase: 'key-secret', unknown: true },
        unknown: true
      }
    })

    const expected = {
      user: 'alice',
      tls: { caFile: '/ca.pem', walletDir: '/wallet' },
      ssh: { user: 'jump', auth: 'password', keyFile: '~/.ssh/id' }
    }
    assert.deepEqual(mounted.host.data().storage['conn:unsafe:local'], expected)
    assert.deepEqual(await mounted.request('conn.getLocal', { connId: 'unsafe' }), {
      local: expected,
      hasPassword: false,
      hasSshPassword: false,
      hasSshPassphrase: false,
      secretsProtection: 'os-keyring'
    })
  } finally {
    await mounted.deactivate()
  }
})

test('conn.saveLocal drops fields with invalid types or SSH auth values', async () => {
  const mounted = await mountWorker(worker)
  try {
    await mounted.request('conn.saveLocal' as never, {
      connId: 'invalid-types',
      local: {
        user: 12,
        tls: { caFile: 7, walletDir: false },
        ssh: { user: false, auth: 'root', keyFile: 9 }
      }
    })
    assert.deepEqual(mounted.host.data().storage['conn:invalid-types:local'], {})
  } finally {
    await mounted.deactivate()
  }
})
