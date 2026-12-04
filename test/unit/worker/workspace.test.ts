import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, symlink, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { hostError, mockHost, mountWorker } from 'orca/testing'
import * as worker from '../../../src/worker/index.ts'
import { findMatchingWorkspaceFile } from '../../../src/worker/workspace-scan.ts'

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
    assert.deepEqual(mounted.host.callsOf('statusBar.update'), [{ id: 'open-last', tooltip: 'Open database.orcadb' }])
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
    assert.equal(mounted.host.callsOf('statusBar.update').length, 2)
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('open-last opens a recorded workspace after the host rejects its absolute path', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'recent.orcadb')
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
    await mounted.command('open-last')
    assert.deepEqual(mounted.host.calls
      .filter(call => call.method === 'workspace.open' || call.method === 'editor.open')
      .map(call => ({ method: call.method, params: call.params })), [
      { method: 'workspace.open', params: { workspaceId: 'local-1' } },
      { method: 'editor.open', params: { workspaceId: 'local-1', path: file } },
      { method: 'editor.open', params: { workspaceId: 'local-1', path: 'recent.orcadb' } }
    ])
    assert.deepEqual(mounted.host.callsOf('editor.open'), [
      { workspaceId: 'local-1', path: file },
      { workspaceId: 'local-1', path: 'recent.orcadb' }
    ])
    assert.ok(mounted.host.refusals.some(refusal => refusal.method === 'editor.open' && refusal.code === 'invalid_params'))
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('open-last retries with a workspace-relative path when the host rejects an absolute path', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'nested', 'recent.orcadb')
  await mkdir(join(root, 'nested'))
  await writeFile(file, document)
  const mounted = await mountWorker(worker, {
    host: mockHost({
      storage: { lastWorkspace: { workspaceId: 'local-1', path: file, name: basename(file), at: 123 } },
      results: {
        'workspace.list': { workspaces: [{ id: 'local-1', kind: 'folder', name: 'Project', branch: null, path: root, hostId: 'local' }], truncated: false },
        'workspace.open': { opened: true },
        'editor.open': (params: unknown) => {
          if ((params as { path: string }).path.startsWith(root)) throw hostError('invalid_params')
          return { opened: true }
        }
      }
    })
  })
  try {
    await mounted.command('open-last')
    assert.deepEqual(mounted.host.callsOf('editor.open'), [
      { workspaceId: 'local-1', path: file },
      { workspaceId: 'local-1', path: join('nested', 'recent.orcadb') }
    ])
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})

test('open-last propagates workspace.open failures without opening the file', async () => {
  const root = await temporaryDirectory()
  const file = join(root, 'recent.orcadb')
  await writeFile(file, document)
  const mounted = await mountWorker(worker, {
    host: mockHost({
      storage: { lastWorkspace: { workspaceId: 'local-1', path: file, name: basename(file), at: 123 } },
      results: {
        'workspace.list': { workspaces: [{ id: 'local-1', kind: 'folder', name: 'Project', branch: null, path: root, hostId: 'local' }], truncated: false },
        'workspace.open': () => { throw hostError('unavailable', 'workspace could not be shown') },
        'editor.open': { opened: true }
      }
    })
  })
  try {
    await assert.rejects(mounted.command('open-last'), error =>
      (error as { code?: string }).code === 'unavailable'
    )
    assert.deepEqual(mounted.host.callsOf('workspace.open'), [{ workspaceId: 'local-1' }])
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
      storage: { lastWorkspace: { workspaceId: 'local-1', path: join(root, 'gone.orcadb'), name: 'gone.orcadb', at: 123 } },
      results: { 'workspace.list': { workspaces: [{ id: 'local-1', kind: 'folder', name: 'Project', branch: null, path: root, hostId: 'local' }], truncated: false } }
    })
  })
  try {
    await mounted.command('open-last')
    assert.equal(mounted.host.data().storage.lastWorkspace, undefined)
    assert.ok(mounted.host.callsOf('notifications.show').some(params =>
      (params as { body?: string }).body === 'No database workspace yet. Create one from the + menu: New database workspace.'
    ))
  } finally {
    await mounted.deactivate()
    await rm(root, { recursive: true, force: true })
  }
})
