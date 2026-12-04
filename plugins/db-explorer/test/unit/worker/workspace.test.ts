import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { hostError, mockHost, mountWorker } from 'orca/testing'
import * as worker from '../../../src/worker/index.ts'
import { findMatchingWorkspaceFile } from '../../../src/worker/workspace-scan.ts'
import { copyIntoWorkspace } from '../../../src/worker/handlers/workspace.ts'

const document = '{"connections":[]}'
const fingerprint = {
  sha256: createHash('sha256').update(document).digest('hex'),
  size: Buffer.byteLength(document)
}

async function temporaryDirectory(): Promise<string> {
  return mkdtemp(join(tmpdir(), 'db-explorer-workspace-'))
}

test('workspace scanner finds a local .orcadb file by size and SHA-256', async () => {
  const root = await temporaryDirectory()
  try {
    await writeFile(join(root, 'database.orcadb'), document)
    await writeFile(join(root, 'different.orcadb'), 'x'.repeat(fingerprint.size))
    const match = await findMatchingWorkspaceFile([
      { id: 'local-workspace', name: 'Project', path: root, hostId: null }
    ], 'local-workspace', fingerprint)
    assert.ok(match)
    assert.equal(match.workspaceId, 'local-workspace')
    assert.equal(match.path, join(root, 'database.orcadb'))
    assert.equal(match.name, 'database.orcadb')
    assert.equal(typeof match.at, 'number')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('workspace scanner chooses the newest matching file and prefers the focused workspace', async () => {
  const root = await temporaryDirectory()
  const otherRoot = await temporaryDirectory()
  try {
    const older = join(root, 'older.orcadb')
    const newer = join(root, 'newer.orcadb')
    await writeFile(older, document)
    await writeFile(newer, document)
    await utimes(older, new Date(1_600_000_000_000), new Date(1_600_000_000_000))
    await utimes(newer, new Date(1_700_000_000_000), new Date(1_700_000_000_000))
    await writeFile(join(otherRoot, 'other.orcadb'), document)
    const match = await findMatchingWorkspaceFile([
      { id: 'other', name: 'Other', path: otherRoot, hostId: 'local' },
      { id: 'focused', name: 'Focused', path: root, hostId: 'local' }
    ], 'focused', fingerprint)
    assert.equal(match?.workspaceId, 'focused')
    assert.equal(match?.path, newer)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(otherRoot, { recursive: true, force: true })
  }
})

test('workspace scanner skips excluded and symlinked directories', async () => {
  const root = await temporaryDirectory()
  const linkedRoot = await temporaryDirectory()
  try {
    for (const name of ['node_modules', '.git', '.orca', 'dist', 'build', 'target', '.venv']) {
      const directory = join(root, name)
      await mkdir(directory)
      await writeFile(join(directory, `${name.replaceAll('.', '')}.orcadb`), document)
    }
    await writeFile(join(linkedRoot, 'linked.orcadb'), document)
    await symlink(linkedRoot, join(root, 'linked-directory'), 'dir')
    const match = await findMatchingWorkspaceFile([
      { id: 'local', name: 'Project', path: root, hostId: 'local' }
    ], undefined, fingerprint)
    assert.equal(match, null)
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(linkedRoot, { recursive: true, force: true })
  }
})

test('workspace scanner does not descend beyond four directory levels', async () => {
  const root = await temporaryDirectory()
  try {
    const deep = join(root, 'one', 'two', 'three', 'four', 'five')
    await mkdir(deep, { recursive: true })
    await writeFile(join(deep, 'too-deep.orcadb'), document)
    const match = await findMatchingWorkspaceFile([
      { id: 'local', name: 'Project', path: root, hostId: 'local' }
    ], undefined, fingerprint)
    assert.equal(match, null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('workspace scanner ignores non-local and WSL workspaces', async () => {
  const root = await temporaryDirectory()
  try {
    await writeFile(join(root, 'remote.orcadb'), document)
    const match = await findMatchingWorkspaceFile([
      { id: 'remote', name: 'Remote', path: root, hostId: 'ssh:server' },
      { id: 'wsl', name: 'WSL', path: '\\\\wsl.localhost\\Ubuntu\\project', hostId: 'local' }
    ], undefined, fingerprint)
    assert.equal(match, null)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('workspace.noteOpened rejects malformed hashes and sizes before scanning', async () => {
  const mounted = await mountWorker(worker, { host: mockHost() })
  try {
    const invalidInputs = [
      { sha256: 'z'.repeat(64), size: 0 },
      { sha256: 'a'.repeat(63), size: 0 },
      { sha256: 'a'.repeat(64), size: -1 },
      { sha256: 'a'.repeat(64), size: 64 * 1024 * 1024 + 1 },
      { sha256: 'a'.repeat(64), size: 1.5 },
      { sha256: 'a'.repeat(64), size: '1' }
    ]
    for (const input of invalidInputs) {
      await assert.rejects(
        mounted.request('workspace.noteOpened', input as never),
        error => /\[invalid\]/.test(error instanceof Error ? error.message : String(error))
      )
    }
    assert.deepEqual(mounted.host.callsOf('workspace.list'), [])
  } finally {
    await mounted.deactivate()
  }
})

test('workspace.noteOpened saves the matching file and updates the status bar tooltip', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'database.orcadb')
  await writeFile(file, document)
  const mounted = await mountWorker(worker, {
    host: mockHost({
      results: {
        'workspace.list': { workspaces: [{ id: 'local-1', kind: 'folder', name: 'Project', branch: null, path: root, hostId: 'local' }], truncated: false },
        'statusBar.update': null
      }
    })
  })
  try {
    await mounted.request('workspace.noteOpened', { workspaceId: 'local-1', ...fingerprint })
    const saved = mounted.host.data().storage.lastWorkspace as { workspaceId: string; path: string; name: string }
    assert.equal(saved.workspaceId, 'local-1')
    assert.equal(saved.path, file)
    assert.equal(saved.name, 'database.orcadb')
    const perWorkspace = mounted.host.data().storage.lastWorkspaceByWorkspace as Record<string, { path: string; name: string; at: number }>
    assert.deepEqual({ path: perWorkspace['local-1']?.path, name: perWorkspace['local-1']?.name }, {
      path: file,
      name: 'database.orcadb'
    })
    assert.deepEqual(mounted.host.callsOf('statusBar.update'), [{ id: 'open-last', tooltip: 'Open database.orcadb' }])
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('panel.workspace reads the last workspace and strips personal fields', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'panel.orcadb')
  await writeFile(file, JSON.stringify({
    format: 1,
    connections: [{
      id: 'pg', name: 'Local PG', driver: 'postgres', host: 'localhost', port: 5432,
      user: 'private-user', password: 'private-password', custom: 'discarded',
      tls: { mode: 'require', caFile: '/private/ca.pem' },
      ssh: { host: 'jump', port: 22, user: 'private-ssh-user', password: 'private-ssh-password' },
      schemas: ['app']
    }]
  }))
  const mounted = await mountWorker(worker, {
    host: mockHost({ storage: { lastWorkspace: { workspaceId: 'local-1', path: file, name: basename(file), at: 123 } } })
  })
  try {
    const answer = await mounted.request('panel.workspace' as never, {} as never) as {
      workspace: { name: string } | null
      connections: unknown[]
      error?: string
    }
    assert.deepEqual(answer, {
      workspace: { name: 'panel.orcadb' },
      connections: [{
        id: 'pg', name: 'Local PG', driver: 'postgres', host: 'localhost', port: 5432,
        tls: { mode: 'require' }, ssh: { host: 'jump', port: 22 }, schemas: ['app']
      }]
    })
    assert.doesNotMatch(JSON.stringify(answer), /private-/)
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('panel.workspace returns an empty workspace for missing files without exposing filesystem errors', async () => {
  const mounted = await mountWorker(worker, {
    host: mockHost({ storage: { lastWorkspace: {
      workspaceId: 'local-1', path: join(tmpdir(), 'does-not-exist.orcadb'), name: 'missing.orcadb', at: 123
    } } })
  })
  try {
    const answer = await mounted.request('panel.workspace' as never, {} as never) as {
      workspace: { name: string } | null
      connections: unknown[]
      error?: string
    }
    assert.equal(answer.workspace, null)
    assert.deepEqual(answer.connections, [])
    assert.match(answer.error ?? '', /unavailable|could not be read/i)
    assert.doesNotMatch(answer.error ?? '', /ENOENT|does-not-exist/)
  } finally {
    await mounted.deactivate()
  }
})

test('panel.workspace rejects invalid and overlarge workspace documents with safe errors', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'bad.orcadb')
  // Written before the worker starts: startup drops records whose file is missing.
  await writeFile(file, '{invalid')
  const mounted = await mountWorker(worker, {
    host: mockHost({ storage: { lastWorkspace: { workspaceId: 'local-1', path: file, name: 'bad.orcadb', at: 123 } } })
  })
  try {
    const invalid = await mounted.request('panel.workspace' as never, {} as never) as { workspace: unknown; error?: string }
    assert.equal(invalid.workspace, null)
    assert.match(invalid.error ?? '', /invalid json/i)

    await writeFile(file, Buffer.alloc(1024 * 1024 + 1, 32))
    const large = await mounted.request('panel.workspace' as never, {} as never) as { workspace: unknown; error?: string }
    assert.equal(large.workspace, null)
    assert.match(large.error ?? '', /1 mib|1 mb|too large/i)
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('opening a different workspace posts a panel.workspaceChanged event', async () => {
  const root = await temporaryDirectory()
  const first = join(root, 'first.orcadb')
  const second = join(root, 'second.orcadb')
  const firstText = '{"format":1,"connections":[]}'
  const secondText = '{"format":1,"connections":[{"id":"pg","name":"PG","driver":"postgres","host":"localhost","port":5432}]}'
  await writeFile(first, firstText)
  await writeFile(second, secondText)
  const mounted = await mountWorker(worker, {
    host: mockHost({
      results: {
        'workspace.list': {
          workspaces: [{ id: 'local-1', kind: 'folder', name: 'Project', branch: null, path: root, hostId: 'local' }],
          truncated: false
        },
        'statusBar.update': null
      }
    })
  })
  try {
    for (const text of [firstText, secondText]) {
      await mounted.request('workspace.noteOpened', {
        workspaceId: 'local-1',
        sha256: createHash('sha256').update(text).digest('hex'),
        size: Buffer.byteLength(text)
      })
    }
    assert.ok(mounted.posts.some(post => post.event === 'panel.workspaceChanged'
      && (post.payload as { name?: string } | undefined)?.name === 'second.orcadb'))
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('workspace.noteOpened reuses the current match for an identical fingerprint', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'database.orcadb')
  await writeFile(file, document)
  const mounted = await mountWorker(worker, {
    host: mockHost({
      results: {
        'workspace.list': { workspaces: [{ id: 'local-1', kind: 'folder', name: 'Project', branch: null, path: root, hostId: 'local' }], truncated: false },
        'statusBar.update': null
      }
    })
  })
  try {
    await mounted.request('workspace.noteOpened', { workspaceId: 'local-1', ...fingerprint })
    const first = mounted.host.data().storage.lastWorkspace as { at: number }
    await new Promise(resolve => setTimeout(resolve, 5))
    await mounted.request('workspace.noteOpened', { workspaceId: 'local-1', ...fingerprint })
    const second = mounted.host.data().storage.lastWorkspace as { at: number }
    assert.equal(mounted.host.callsOf('workspace.list').length, 1)
    assert.ok(second.at > first.at)
    assert.deepEqual(mounted.host.callsOf('statusBar.update').at(-1), {
      id: 'open-last',
      tooltip: 'Open database.orcadb'
    })
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('open-last opens the focused workspace record without changing workspaces', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'recent.orcadb')
  await writeFile(file, document)
  const mounted = await mountWorker(worker, {
    host: mockHost({
      storage: {
        lastWorkspace: { workspaceId: 'source', path: file, name: basename(file), at: 123 },
        lastWorkspaceByWorkspace: { focused: { path: file, name: basename(file), at: 123 } }
      },
      results: {
        'workspace.readContext': { workspaceId: 'focused', branch: '', displayName: 'Focused', terminals: [] },
        'workspace.list': { workspaces: [{ id: 'focused', kind: 'folder', name: 'Focused', branch: null, path: root, hostId: 'local' }], truncated: false },
        'editor.open': { opened: true }
      }
    })
  })
  try {
    await mounted.command('open-last')
    assert.deepEqual(mounted.host.callsOf('editor.open'), [{ workspaceId: 'focused', path: 'recent.orcadb' }])
    assert.deepEqual(mounted.host.callsOf('workspace.open'), [])
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('panel.openWorkspace reuses the last-workspace opener and opens the full editor tab', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'from-panel.orcadb')
  await writeFile(file, document)
  const mounted = await mountWorker(worker, {
    host: mockHost({
      storage: { lastWorkspace: { workspaceId: 'local-1', path: file, name: basename(file), at: 123 } },
      results: {
        'workspace.list': { workspaces: [{ id: 'local-1', kind: 'folder', name: 'Project', branch: null, path: root, hostId: 'local' }], truncated: false },
        'workspace.open': { opened: true },
        'editor.open': { opened: true }
      }
    })
  })
  try {
    await mounted.request('panel.openWorkspace' as never, {} as never)
    assert.deepEqual(mounted.host.callsOf('workspace.open'), [{ workspaceId: 'local-1' }])
    assert.deepEqual(mounted.host.callsOf('editor.open'), [
      { workspaceId: 'local-1', path: file },
      { workspaceId: 'local-1', path: 'from-panel.orcadb' }
    ])
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('open-last migrates an old global record into the per-workspace map', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'recent.orcadb')
  await writeFile(file, document)
  const mounted = await mountWorker(worker, {
    host: mockHost({
      storage: { lastWorkspace: { workspaceId: 'source', path: file, name: basename(file), at: 123 } },
      results: {
        'workspace.readContext': { workspaceId: 'source', branch: '', displayName: 'Source', terminals: [] },
        'workspace.list': { workspaces: [{ id: 'source', kind: 'folder', name: 'Source', branch: null, path: root, hostId: 'local' }], truncated: false },
        'editor.open': { opened: true }
      }
    })
  })
  try {
    await mounted.command('open-last')
    const records = mounted.host.data().storage.lastWorkspaceByWorkspace as Record<string, { path: string; name: string; at: number }>
    assert.deepEqual(records.source, { path: file, name: 'recent.orcadb', at: 123 })
    assert.deepEqual(mounted.host.callsOf('editor.open'), [{ workspaceId: 'source', path: 'recent.orcadb' }])
    assert.deepEqual(mounted.host.callsOf('workspace.open'), [])
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('open-last falls back to the owning workspace when the focused copy cannot be opened', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'recent.orcadb')
  await writeFile(file, document)
  const mounted = await mountWorker(worker, {
    host: mockHost({
      storage: {
        lastWorkspace: { workspaceId: 'source', path: file, name: basename(file), at: 123 },
        lastWorkspaceByWorkspace: { other: { path: file, name: basename(file), at: 100 } }
      },
      results: {
        'workspace.readContext': { workspaceId: 'focused', branch: '', displayName: 'Focused', terminals: [] },
        'workspace.list': { workspaces: [
          { id: 'focused', kind: 'folder', name: 'Focused', branch: null, path: root, hostId: 'local' },
          { id: 'source', kind: 'folder', name: 'Source', branch: null, path: root, hostId: 'local' }
        ], truncated: false },
        'workspace.open': { opened: true },
        'editor.open': (params: unknown) => {
          if ((params as { workspaceId: string }).workspaceId === 'focused') throw hostError('unavailable')
          return { opened: true }
        }
      }
    })
  })
  try {
    await mounted.command('open-last')
    assert.deepEqual(mounted.host.callsOf('editor.open'), [
      { workspaceId: 'focused', path: 'recent.orcadb' },
      { workspaceId: 'source', path: file },
      { workspaceId: 'source', path: 'recent.orcadb' }
    ])
    assert.deepEqual(mounted.host.callsOf('workspace.open'), [{ workspaceId: 'source' }])
    const calls = mounted.host.calls.map(call => call.method)
    assert.ok(calls.indexOf('editor.open') < calls.indexOf('workspace.open'))
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('open-last retries with a workspace-relative path in the source workspace', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'nested', 'recent.orcadb')
  await mkdir(join(root, 'nested'))
  await writeFile(file, document)
  const mounted = await mountWorker(worker, {
    host: mockHost({
      storage: { lastWorkspace: { workspaceId: 'source', path: file, name: basename(file), at: 123 } },
      results: {
        'workspace.readContext': { workspaceId: 'focused', branch: '', displayName: 'Focused', terminals: [] },
        'workspace.list': { workspaces: [{ id: 'source', kind: 'folder', name: 'Project', branch: null, path: root, hostId: 'local' }], truncated: false },
        'workspace.open': { opened: true },
        'editor.open': (params: unknown) => {
          const { workspaceId, path } = params as { workspaceId: string; path: string }
          if (workspaceId === 'focused') throw hostError('unavailable')
          if (path.startsWith(root)) throw hostError('invalid_params')
          return { opened: true }
        }
      }
    })
  })
  try {
    await mounted.command('open-last')
    assert.deepEqual(mounted.host.callsOf('editor.open'), [
      { workspaceId: 'source', path: file },
      { workspaceId: 'source', path: join('nested', 'recent.orcadb') }
    ])
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('open-last propagates source workspace.open failures when the focused workspace is unknown', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'recent.orcadb')
  await writeFile(file, document)
  const mounted = await mountWorker(worker, {
    host: mockHost({
      storage: { lastWorkspace: { workspaceId: 'source', path: file, name: basename(file), at: 123 } },
      results: {
        'workspace.readContext': { workspaceId: 'focused', branch: '', displayName: 'Focused', terminals: [] },
        'workspace.list': { workspaces: [{ id: 'source', kind: 'folder', name: 'Project', branch: null, path: root, hostId: 'local' }], truncated: false },
        'workspace.open': () => { throw hostError('unavailable', 'workspace could not be shown') },
        'editor.open': (params: unknown) => {
          if ((params as { workspaceId: string }).workspaceId === 'focused') throw hostError('invalid_params')
          return { opened: true }
        }
      }
    })
  })
  try {
    await assert.rejects(mounted.command('open-last'), error =>
      (error as { code?: string }).code === 'unavailable'
    )
    assert.deepEqual(mounted.host.callsOf('workspace.open'), [{ workspaceId: 'source' }])
    assert.deepEqual(mounted.host.callsOf('editor.open'), [])
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('open-last clears a missing file record and shows the creation notification', async () => {
  const root = await temporaryDirectory()
  const mounted = await mountWorker(worker, {
    host: mockHost({
      storage: {
        lastWorkspace: { workspaceId: 'local-1', path: join(root, 'gone.orcadb'), name: 'gone.orcadb', at: 123 },
        lastWorkspaceByWorkspace: {
          'local-1': { path: join(root, 'gone.orcadb'), name: 'gone.orcadb', at: 123 }
        }
      },
      results: { 'workspace.readContext': { workspaceId: 'local-1', branch: '', displayName: 'Project', terminals: [] } }
    })
  })
  try {
    await mounted.command('open-last')
    assert.equal(mounted.host.data().storage.lastWorkspace, undefined)
    assert.deepEqual(mounted.host.data().storage.lastWorkspaceByWorkspace, {})
    assert.ok(mounted.host.callsOf('notifications.show').some(params =>
      (params as { body?: string }).body === 'No database workspace yet. Create one from the + menu: New database workspace.'
    ))
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('workspace history keeps the 50 newest workspace records', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'database.orcadb')
  await writeFile(file, document)
  const lastWorkspaceByWorkspace = Object.fromEntries(Array.from({ length: 50 }, (_, index) => [
    `workspace-${index}`,
    { path: file, name: basename(file), at: index + 1 }
  ]))
  const mounted = await mountWorker(worker, {
    host: mockHost({
      storage: { lastWorkspaceByWorkspace },
      results: {
        'workspace.list': { workspaces: [{ id: 'source', kind: 'folder', name: 'Project', branch: null, path: root, hostId: 'local' }], truncated: false },
        'statusBar.update': null
      }
    })
  })
  try {
    await mounted.request('workspace.noteOpened', { workspaceId: 'new-workspace', ...fingerprint })
    const records = mounted.host.data().storage.lastWorkspaceByWorkspace as Record<string, unknown>
    assert.equal(Object.keys(records).length, 50)
    assert.equal(records['workspace-0'], undefined)
    assert.ok(records['new-workspace'])
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('workspace.changed updates the tooltip for the newly focused workspace', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'database.orcadb')
  await writeFile(file, document)
  const mounted = await mountWorker(worker, {
    host: mockHost({
      storage: {
        lastWorkspace: { workspaceId: 'source', path: file, name: basename(file), at: 123 },
        lastWorkspaceByWorkspace: { other: { path: file, name: basename(file), at: 100 } }
      },
      results: {
        'workspace.list': { workspaces: [{ id: 'source', kind: 'folder', name: 'Source project', branch: null, path: root, hostId: 'local' }], truncated: false },
        'statusBar.update': null
      }
    })
  })
  try {
    await mounted.emit('workspace.changed', {
      context: { workspaceId: 'focused', branch: '', displayName: 'Focused project', terminals: [] }
    })
    assert.deepEqual(mounted.host.callsOf('statusBar.update').at(-1), {
      id: 'open-last',
      tooltip: 'Open database.orcadb (from Source project)'
    })
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('copyIntoWorkspace reuses an identical file, never overwrites, and picks a free name', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dbx-copy-'))
  try {
    const sourceDir = join(root, 'other')
    const target = join(root, 'here')
    await mkdir(sourceDir)
    await mkdir(target)
    const source = join(sourceDir, 'demo.orcadb')
    await writeFile(source, 'connections-v1')

    const first = await copyIntoWorkspace(source, target)
    assert.equal(first, join(target, 'demo.orcadb'))
    assert.equal(await readFile(first, 'utf8'), 'connections-v1')
    assert.equal(await copyIntoWorkspace(source, target), first)

    await writeFile(first, 'edited here')
    const second = await copyIntoWorkspace(source, target)
    assert.equal(second, join(target, 'demo-2.orcadb'))
    assert.equal(await readFile(first, 'utf8'), 'edited here')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('open-last copies the file into the focused local workspace and opens it there', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dbx-open-here-'))
  try {
    const owner = join(root, 'owner')
    const here = join(root, 'here')
    await mkdir(owner)
    await mkdir(here)
    const file = join(owner, 'demo.orcadb')
    await writeFile(file, document)
    const mounted = await mountWorker(worker, {
      host: mockHost({
        storage: { lastWorkspace: { workspaceId: 'owner', path: file, name: 'demo.orcadb', at: 1 } },
        results: {
          'workspace.readContext': { workspaceId: 'here', branch: 'main', displayName: 'here', terminals: [] },
          'workspace.list': {
            workspaces: [
              { id: 'owner', kind: 'folder', name: 'Owner', branch: null, path: owner, hostId: 'local' },
              { id: 'here', kind: 'folder', name: 'Here', branch: null, path: here, hostId: 'local' }
            ],
            truncated: false
          },
          'editor.open': { opened: true }
        }
      })
    })
    try {
      await mounted.command('open-last')
      assert.deepEqual(mounted.host.callsOf('workspace.open'), [])
      assert.deepEqual(mounted.host.callsOf('editor.open'), [{ workspaceId: 'here', path: 'demo.orcadb' }])
      assert.equal(await readFile(join(here, 'demo.orcadb'), 'utf8'), document)
    } finally {
      await mounted.deactivate()
    }
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

function focusedHost(here: string) {
  return mockHost({
    results: {
      'workspace.readContext': { workspaceId: 'here', branch: 'main', displayName: 'here', terminals: [] },
      'workspace.list': {
        workspaces: [{ id: 'here', kind: 'folder', name: 'Here', branch: null, path: here, hostId: 'local' }],
        truncated: false
      },
      'editor.open': { opened: true }
    }
  })
}

test('open-last with no history creates database.orcadb in the focused workspace and opens it', async () => {
  const here = await mkdtemp(join(tmpdir(), 'dbx-create-here-'))
  try {
    const mounted = await mountWorker(worker, { host: focusedHost(here) })
    try {
      await mounted.command('open-last')
      assert.deepEqual(mounted.host.callsOf('editor.open'), [{ workspaceId: 'here', path: 'database.orcadb' }])
      assert.deepEqual(JSON.parse(await readFile(join(here, 'database.orcadb'), 'utf8')), { format: 1, connections: [] })
      assert.deepEqual(mounted.host.callsOf('notifications.show'), [])
      const records = mounted.host.data().storage.lastWorkspaceByWorkspace as Record<string, { path: string }>
      assert.equal(records.here?.path, join(here, 'database.orcadb'))
    } finally {
      await mounted.deactivate()
    }
  } finally {
    await rm(here, { recursive: true, force: true })
  }
})

test('open-last with no history opens an existing .orcadb in the focused workspace root without creating one', async () => {
  const here = await mkdtemp(join(tmpdir(), 'dbx-existing-here-'))
  try {
    await writeFile(join(here, 'demo.orcadb'), document)
    const mounted = await mountWorker(worker, { host: focusedHost(here) })
    try {
      await mounted.command('open-last')
      assert.deepEqual(mounted.host.callsOf('editor.open'), [{ workspaceId: 'here', path: 'demo.orcadb' }])
      await assert.rejects(readFile(join(here, 'database.orcadb')))
    } finally {
      await mounted.deactivate()
    }
  } finally {
    await rm(here, { recursive: true, force: true })
  }
})

test('panel.workspace without history shows the focused workspace database file without creating one', async () => {
  const here = await mkdtemp(join(tmpdir(), 'dbx-panel-here-'))
  try {
    const mounted = await mountWorker(worker, { host: focusedHost(here) })
    try {
      const empty = await mounted.request('panel.workspace' as never, {} as never) as { workspace: unknown }
      assert.equal(empty.workspace, null)
      assert.deepEqual(await readdir(here), [])

      await writeFile(join(here, 'team.orcadb'), JSON.stringify({ format: 1, connections: [{ id: 'c-1', name: 'Local', driver: 'postgres', host: 'localhost', port: 5432, database: 'app' }] }))
      const answer = await mounted.request('panel.workspace' as never, {} as never) as {
        workspace: { name: string } | null; connections: { id: string }[]
      }
      assert.equal(answer.workspace?.name, 'team.orcadb')
      assert.ok(answer.connections.length > 0)
    } finally {
      await mounted.deactivate()
    }
  } finally {
    await rm(here, { recursive: true, force: true })
  }
})
