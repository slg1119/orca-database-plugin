import { open, stat } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { appError } from '../../shared/protocol.ts'
import type { ConnectionConfig } from '../../shared/model.ts'
import { parseOrcadb } from '../../shared/orcadb.ts'
import type { WorkerContext } from './context.ts'
import { findMatchingWorkspaceFile, type WorkspaceFileMatch } from '../workspace-scan.ts'

const LAST_WORKSPACE_KEY = 'lastWorkspace'
const MAX_DOCUMENT_BYTES = 64 * 1024 * 1024
const MAX_PANEL_DOCUMENT_BYTES = 1024 * 1024
const OPEN_LAST_NOTICE = 'No database workspace yet. Create one from the + menu: New database workspace.'
const PANEL_FILE_UNAVAILABLE = 'The last database workspace file is unavailable or could not be read.'

type NoteOpenedInput = { workspaceId?: string; sha256: string; size: number }

type LastWorkspace = WorkspaceFileMatch

function invalidNoteInput(): never {
  throw appError('invalid', 'Workspace document fingerprint is invalid')
}

function validateNoteOpenedInput(input: unknown): NoteOpenedInput {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return invalidNoteInput()
  const value = input as Record<string, unknown>
  const allowed = new Set(['workspaceId', 'sha256', 'size'])
  if (Object.keys(value).some(key => !allowed.has(key))) return invalidNoteInput()
  if ('workspaceId' in value && (typeof value.workspaceId !== 'string' || !value.workspaceId.trim())) return invalidNoteInput()
  if (typeof value.sha256 !== 'string' || !/^[\da-f]{64}$/i.test(value.sha256)) return invalidNoteInput()
  if (!Number.isInteger(value.size) || (value.size as number) < 0 || (value.size as number) > MAX_DOCUMENT_BYTES) {
    return invalidNoteInput()
  }
  return {
    ...(typeof value.workspaceId === 'string' ? { workspaceId: value.workspaceId } : {}),
    sha256: value.sha256,
    size: value.size as number
  }
}

function isLastWorkspace(value: unknown): value is LastWorkspace {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return typeof record.workspaceId === 'string'
    && record.workspaceId.length > 0
    && typeof record.path === 'string'
    && isAbsolute(record.path)
    && typeof record.name === 'string'
    && record.name.length > 0
    && typeof record.at === 'number'
    && Number.isFinite(record.at)
}

function hostErrorCode(error: unknown): string | undefined {
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'string' ? code : undefined
}

function validatePanelInput(input: unknown): void {
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length > 0) {
    throw appError('invalid', 'Panel request does not accept input')
  }
}

function panelConnection(connection: ConnectionConfig): ConnectionConfig {
  const safe: ConnectionConfig = {
    id: connection.id,
    name: connection.name,
    driver: connection.driver,
    host: connection.host,
    port: connection.port
  }
  if (typeof connection.database === 'string') safe.database = connection.database
  if (typeof connection.connectString === 'string') safe.connectString = connection.connectString
  if (typeof connection.readOnly === 'boolean') safe.readOnly = connection.readOnly
  if (connection.color === 'red' || connection.color === 'orange' || connection.color === 'yellow'
    || connection.color === 'green' || connection.color === 'blue' || connection.color === 'purple') {
    safe.color = connection.color
  }
  if (connection.oracle && typeof connection.oracle.sid === 'boolean') {
    safe.oracle = { sid: connection.oracle.sid }
  }
  if (connection.tls && ['disable', 'require', 'verify-ca', 'verify-full'].includes(connection.tls.mode)) {
    safe.tls = { mode: connection.tls.mode }
  }
  if (connection.ssh && typeof connection.ssh.host === 'string' && Number.isInteger(connection.ssh.port)) {
    safe.ssh = { host: connection.ssh.host, port: connection.ssh.port }
  }
  if (Array.isArray(connection.schemas) && connection.schemas.every(schema => typeof schema === 'string')) {
    safe.schemas = [...connection.schemas]
  }
  return safe
}

async function readPanelDocument(path: string): Promise<{ text: string } | { error: string }> {
  let file
  try {
    file = await open(path, 'r')
    const metadata = await file.stat()
    if (!metadata.isFile()) return { error: PANEL_FILE_UNAVAILABLE }
    if (metadata.size > MAX_PANEL_DOCUMENT_BYTES) {
      return { error: 'The last database workspace is too large for the sidebar (1 MiB maximum).' }
    }

    const bytes = Buffer.alloc(MAX_PANEL_DOCUMENT_BYTES + 1)
    let offset = 0
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset)
      if (bytesRead === 0) break
      offset += bytesRead
    }
    if (offset > MAX_PANEL_DOCUMENT_BYTES) {
      return { error: 'The last database workspace is too large for the sidebar (1 MiB maximum).' }
    }
    return { text: bytes.subarray(0, offset).toString('utf8') }
  } catch {
    return { error: PANEL_FILE_UNAVAILABLE }
  } finally {
    try { await file?.close() } catch { /* The read result already carries a safe error. */ }
  }
}

async function showNoWorkspace(context: WorkerContext, signal: AbortSignal): Promise<void> {
  await context.orca.storage.delete(LAST_WORKSPACE_KEY)
  await context.orca.host.call('notifications.show', {
    title: 'DB Explorer',
    body: OPEN_LAST_NOTICE
  }, { signal })
}

async function openLastWorkspace(context: WorkerContext, signal: AbortSignal): Promise<void> {
  const { orca } = context
  const stored = await orca.storage.get(LAST_WORKSPACE_KEY)
  if (!isLastWorkspace(stored)) {
    await showNoWorkspace(context, signal)
    return
  }

  const { workspaces } = await orca.host.call('workspace.list', {}, { signal })
  const workspace = workspaces.find(item => item.id === stored.workspaceId)
  if (!workspace) {
    await showNoWorkspace(context, signal)
    return
  }

  try {
    const file = await stat(stored.path)
    if (!file.isFile()) {
      await showNoWorkspace(context, signal)
      return
    }
  } catch {
    await showNoWorkspace(context, signal)
    return
  }

  await orca.host.call('workspace.open', { workspaceId: workspace.id }, { signal })

  try {
    await orca.host.call('editor.open', { workspaceId: workspace.id, path: stored.path }, { signal })
  } catch (error) {
    if (hostErrorCode(error) !== 'invalid_params') throw error
    await orca.host.call('editor.open', {
      workspaceId: workspace.id,
      path: relative(workspace.path, stored.path)
    }, { signal })
  }
}

export function registerWorkspaceHandlers(context: WorkerContext): void {
  const { orca } = context
  let cachedMatch: { fingerprint: string; record: LastWorkspace } | undefined

  orca.panels.handle('panel.workspace', async input => {
    validatePanelInput(input)
    const last = await orca.storage.get(LAST_WORKSPACE_KEY)
    if (!isLastWorkspace(last)) return { workspace: null, connections: [] }

    const file = await readPanelDocument(last.path)
    if ('error' in file) return { workspace: null, connections: [], error: file.error }
    const parsed = parseOrcadb(file.text)
    if (!parsed.ok) {
      return { workspace: null, connections: [], error: `The last database workspace is invalid: ${parsed.error}` }
    }
    return {
      workspace: { name: last.name },
      connections: parsed.doc.connections.map(panelConnection)
    }
  })

  orca.panels.handle('panel.openWorkspace', async (input, { signal }) => {
    validatePanelInput(input)
    await openLastWorkspace(context, signal)
    return null
  })

  orca.panels.handle('workspace.noteOpened', async (input, { signal }) => {
    const note = validateNoteOpenedInput(input)
    const fingerprint = `${note.sha256.toLowerCase()}:${note.size}`
    const previous = await orca.storage.get(LAST_WORKSPACE_KEY)
    let match: LastWorkspace | null = null

    if (cachedMatch?.fingerprint === fingerprint) {
      if (isLastWorkspace(previous)
        && previous.workspaceId === cachedMatch.record.workspaceId
        && previous.path === cachedMatch.record.path
        && previous.name === cachedMatch.record.name) {
        match = { ...cachedMatch.record, at: Date.now() }
      } else {
        cachedMatch = undefined
      }
    }

    if (!match) {
      const { workspaces } = await orca.host.call('workspace.list', {}, { signal })
      match = await findMatchingWorkspaceFile(workspaces, note.workspaceId, {
        sha256: note.sha256,
        size: note.size
      })
    }

    if (match) {
      const changed = !isLastWorkspace(previous)
        || previous.workspaceId !== match.workspaceId
        || previous.path !== match.path
        || previous.name !== match.name
      cachedMatch = { fingerprint, record: match }
      await orca.storage.set(LAST_WORKSPACE_KEY, match)
      if (changed) orca.panels.post('panel.workspaceChanged', { name: match.name })
    }

    const last = match ?? previous
    if (isLastWorkspace(last)) {
      try {
        await orca.host.call('statusBar.update', {
          id: 'open-last',
          tooltip: `Open ${last.name}`
        }, { signal })
      } catch (error) {
        orca.log(`Could not update the workspace status bar item: ${String(error)}`)
      }
    }
    return null
  })

  orca.commands?.register('open-last', (_args, { signal }) => openLastWorkspace(context, signal))
}
