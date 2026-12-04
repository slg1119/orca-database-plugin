import { open, readdir, readFile, stat, writeFile } from 'node:fs/promises'
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path'
import { appError } from '../../shared/protocol.ts'
import type { ConnectionConfig } from '../../shared/model.ts'
import { parseOrcadb } from '../../shared/orcadb.ts'
import type { WorkerContext } from './context.ts'
import {
  findMatchingWorkspaceFile,
  isLocalWorkspace,
  type WorkspaceFileMatch,
  type WorkspaceFileRecord,
  type WorkspaceScanCandidate
} from '../workspace-scan.ts'

const LAST_WORKSPACE_KEY = 'lastWorkspace'
const LAST_WORKSPACE_BY_WORKSPACE_KEY = 'lastWorkspaceByWorkspace'
const MAX_WORKSPACE_RECORDS = 50
const MAX_DOCUMENT_BYTES = 64 * 1024 * 1024
const MAX_PANEL_DOCUMENT_BYTES = 1024 * 1024
const DEFAULT_TOOLTIP = 'Open last database workspace'
const NEW_DOCUMENT_NAME = 'database.orcadb'
const NEW_DOCUMENT = '{"format":1,"connections":[]}\n'
const OPEN_LAST_NOTICE = 'No database workspace yet. Create one from the + menu: New database workspace.'
const PANEL_FILE_UNAVAILABLE = 'The last database workspace file is unavailable or could not be read.'

type NoteOpenedInput = { workspaceId?: string; sha256: string; size: number }
type LastWorkspace = WorkspaceFileMatch
type WorkspaceHistory = { last: LastWorkspace | undefined; byWorkspace: Record<string, WorkspaceFileRecord> }
type TooltipState = { current: string }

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

function isWorkspaceFileRecord(value: unknown): value is WorkspaceFileRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  return typeof record.path === 'string'
    && isAbsolute(record.path)
    && typeof record.name === 'string'
    && record.name.length > 0
    && typeof record.at === 'number'
    && Number.isFinite(record.at)
}

function isLastWorkspace(value: unknown): value is LastWorkspace {
  return isWorkspaceFileRecord(value)
    && typeof (value as Record<string, unknown>).workspaceId === 'string'
    && ((value as Record<string, unknown>).workspaceId as string).length > 0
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
    driver: connection.driver
  }
  if (connection.driver === 'sqlite') safe.file = connection.file
  else {
    safe.host = connection.host
    safe.port = connection.port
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

function toWorkspaceFileRecord(record: WorkspaceFileRecord): WorkspaceFileRecord {
  return { path: record.path, name: record.name, at: record.at }
}

function limitWorkspaceRecords(records: Record<string, WorkspaceFileRecord>): Record<string, WorkspaceFileRecord> {
  const newest = Object.entries(records)
    .sort(([, left], [, right]) => right.at - left.at)
    .slice(0, MAX_WORKSPACE_RECORDS)
  return Object.fromEntries(newest)
}

function isInsideWorkspace(workspacePath: string, filePath: string): boolean {
  const pathFromRoot = relative(workspacePath, filePath)
  return pathFromRoot.length > 0
    && pathFromRoot !== '..'
    && !pathFromRoot.startsWith(`..${sep}`)
    && !isAbsolute(pathFromRoot)
}

async function fileExists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function writeWorkspaceHistory(context: WorkerContext, history: WorkspaceHistory): Promise<void> {
  const { storage } = context.orca
  await Promise.all([
    storage.set(LAST_WORKSPACE_BY_WORKSPACE_KEY, history.byWorkspace),
    history.last
      ? storage.set(LAST_WORKSPACE_KEY, history.last)
      : storage.delete(LAST_WORKSPACE_KEY)
  ])
}

async function readWorkspaceHistory(context: WorkerContext): Promise<WorkspaceHistory> {
  const { storage } = context.orca
  const [storedLast, storedByWorkspace] = await Promise.all([
    storage.get(LAST_WORKSPACE_KEY),
    storage.get(LAST_WORKSPACE_BY_WORKSPACE_KEY)
  ])
  let last: LastWorkspace | undefined = isLastWorkspace(storedLast) ? storedLast : undefined
  const storedEntries = storedByWorkspace && typeof storedByWorkspace === 'object' && !Array.isArray(storedByWorkspace)
    ? Object.entries(storedByWorkspace as Record<string, unknown>)
    : []
  const validEntries = storedEntries.filter(([workspaceId, record]) => workspaceId.length > 0 && isWorkspaceFileRecord(record))
  const existingEntries = await Promise.all(validEntries.map(async ([workspaceId, record]) => {
    const entry = record as WorkspaceFileRecord
    return await fileExists(entry.path) ? [workspaceId, toWorkspaceFileRecord(entry)] as const : null
  }))
  let byWorkspace = Object.fromEntries(existingEntries.filter((entry): entry is NonNullable<typeof entry> => entry !== null)) as Record<string, WorkspaceFileRecord>

  if (last && !(await fileExists(last.path))) last = undefined
  if (Object.keys(byWorkspace).length === 0 && last) {
    // Migrate the pre-map global value so its owning workspace retains an exact-workspace entry.
    byWorkspace = { [last.workspaceId]: toWorkspaceFileRecord(last) }
  }
  byWorkspace = limitWorkspaceRecords(byWorkspace)

  const history = { last, byWorkspace }
  const mapIsUnchanged = storedByWorkspace == null && Object.keys(byWorkspace).length === 0
    || storedByWorkspace !== null
      && typeof storedByWorkspace === 'object'
      && !Array.isArray(storedByWorkspace)
      && JSON.stringify(storedByWorkspace) === JSON.stringify(byWorkspace)
  const lastIsUnchanged = last
    ? isLastWorkspace(storedLast)
      && storedLast.workspaceId === last.workspaceId
      && storedLast.path === last.path
      && storedLast.name === last.name
      && storedLast.at === last.at
    : storedLast == null
  if (!mapIsUnchanged || !lastIsUnchanged) await writeWorkspaceHistory(context, history)
  return history
}

/** Copies a database file into a workspace root, reusing an identical file and never overwriting. */
export async function copyIntoWorkspace(source: string, workspaceRoot: string): Promise<string> {
  const info = await stat(source)
  if (!info.isFile() || info.size > MAX_DOCUMENT_BYTES) throw new Error('The database workspace file cannot be copied')
  const content = await readFile(source)
  const ext = extname(source) || '.orcadb'
  const stem = basename(source, ext)
  for (let index = 1; index <= 50; index++) {
    const target = join(workspaceRoot, index === 1 ? `${stem}${ext}` : `${stem}-${index}${ext}`)
    try {
      const existing = await readFile(target)
      if (existing.equals(content)) return target
      continue
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
    try {
      await writeFile(target, content, { flag: 'wx' })
      return target
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
  throw new Error('No free file name for the database workspace copy')
}

async function showNoWorkspace(context: WorkerContext, signal: AbortSignal): Promise<void> {
  await context.orca.host.call('notifications.show', {
    title: 'DB Explorer',
    body: OPEN_LAST_NOTICE
  }, { signal })
}

/**
 * With nothing recorded for the focused workspace, opens a database file from its root, creating
 * database.orcadb from the empty template when there is none, so the DB button always opens
 * something. Returns false when the focused workspace is unknown, remote or not writable.
 */
async function openInFocusedWorkspace(
  context: WorkerContext,
  focusedWorkspaceId: string | undefined,
  history: WorkspaceHistory,
  signal: AbortSignal
): Promise<boolean> {
  if (!focusedWorkspaceId) return false
  const { orca } = context
  try {
    const { workspaces } = await orca.host.call('workspace.list', {}, { signal })
    const focused = workspaces.find(item => item.id === focusedWorkspaceId)
    if (!focused || !isLocalWorkspace(focused)) return false
    const names = (await readdir(focused.path, { withFileTypes: true }))
      .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.orcadb'))
      .map(entry => entry.name)
      .sort((a, b) => (a === NEW_DOCUMENT_NAME ? -1 : b === NEW_DOCUMENT_NAME ? 1 : a.localeCompare(b)))
    let name = names[0]
    if (!name) {
      name = NEW_DOCUMENT_NAME
      try {
        await writeFile(join(focused.path, name), NEW_DOCUMENT, { flag: 'wx' })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      }
    }
    const path = join(focused.path, name)
    history.byWorkspace = limitWorkspaceRecords({
      ...history.byWorkspace,
      [focused.id]: { path, name, at: Date.now() }
    })
    await writeWorkspaceHistory(context, history)
    await orca.host.call('editor.open', { workspaceId: focused.id, path: name }, { signal })
    return true
  } catch (error) {
    orca.log(`Could not open a database workspace in the focused workspace: ${String(error)}`)
    return false
  }
}

/**
 * The database file the sidebar should show for the focused Orca workspace: the one last opened
 * there, else a `.orcadb` in its root (database.orcadb first). Never creates a file.
 */
async function focusedPanelFile(context: WorkerContext, signal?: AbortSignal): Promise<{ path: string; name: string } | undefined> {
  const { orca } = context
  try {
    const options = signal ? { signal } : {}
    const workspaceId = (await orca.host.call('workspace.readContext', {}, options))?.workspaceId
    if (!workspaceId) return undefined
    const history = await readWorkspaceHistory(context)
    const recorded = history.byWorkspace[workspaceId]
    if (recorded) return { path: recorded.path, name: recorded.name }
    const { workspaces } = await orca.host.call('workspace.list', {}, options)
    const focused = workspaces.find(item => item.id === workspaceId)
    if (!focused || !isLocalWorkspace(focused)) return undefined
    const names = (await readdir(focused.path, { withFileTypes: true }))
      .filter(entry => entry.isFile() && entry.name.toLowerCase().endsWith('.orcadb'))
      .map(entry => entry.name)
      .sort((a, b) => (a === NEW_DOCUMENT_NAME ? -1 : b === NEW_DOCUMENT_NAME ? 1 : a.localeCompare(b)))
    return names[0] ? { path: join(focused.path, names[0]), name: names[0] } : undefined
  } catch {
    return undefined
  }
}

async function openLastWorkspace(context: WorkerContext, signal: AbortSignal): Promise<void> {
  const { orca } = context
  let focusedWorkspaceId: string | undefined
  try {
    focusedWorkspaceId = (await orca.host.call('workspace.readContext', {}, { signal }))?.workspaceId
  } catch (error) {
    orca.log(`Could not read the focused workspace: ${String(error)}`)
  }

  const history = await readWorkspaceHistory(context)
  const focusedRecord = focusedWorkspaceId ? history.byWorkspace[focusedWorkspaceId] : undefined
  if (focusedWorkspaceId && focusedRecord) {
    let path = focusedRecord.path
    try {
      const { workspaces } = await orca.host.call('workspace.list', {}, { signal })
      const workspace = workspaces.find(item => item.id === focusedWorkspaceId)
      if (workspace && isInsideWorkspace(workspace.path, path)) path = relative(workspace.path, path)
    } catch (error) {
      orca.log(`Could not resolve the focused workspace path: ${String(error)}`)
    }
    await orca.host.call('editor.open', {
      workspaceId: focusedWorkspaceId,
      path
    }, { signal })
    return
  }

  const stored = history.last
  if (!stored) {
    if (!await openInFocusedWorkspace(context, focusedWorkspaceId, history, signal)) await showNoWorkspace(context, signal)
    return
  }

  const { workspaces } = await orca.host.call('workspace.list', {}, { signal })

  // Orca opens only files inside the workspace the tab belongs to ("path must be relative and
  // inside the workspace"), so a database file from another workspace is copied next to the
  // focused one and opened there. The copy holds connections only: passwords never live in it.
  const focused = focusedWorkspaceId ? workspaces.find(item => item.id === focusedWorkspaceId) : undefined
  if (focused && focused.id !== stored.workspaceId && isLocalWorkspace(focused)) {
    try {
      const copied = await copyIntoWorkspace(stored.path, focused.path)
      history.byWorkspace = limitWorkspaceRecords({
        ...history.byWorkspace,
        [focused.id]: { path: copied, name: basename(copied), at: Date.now() }
      })
      await writeWorkspaceHistory(context, history)
      await orca.host.call('editor.open', {
        workspaceId: focused.id,
        path: relative(focused.path, copied)
      }, { signal })
      return
    } catch (error) {
      orca.log(`Could not open the database workspace in the focused workspace: ${String(error)}`)
    }
  }

  const workspace = workspaces.find(item => item.id === stored.workspaceId)
  if (!workspace) {
    if (!await openInFocusedWorkspace(context, focusedWorkspaceId, history, signal)) await showNoWorkspace(context, signal)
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

async function updateOpenLastTooltip(
  context: WorkerContext,
  focusedWorkspaceId: string | undefined,
  history: WorkspaceHistory,
  state: TooltipState,
  signal?: AbortSignal,
  knownWorkspaces?: WorkspaceScanCandidate[],
  knownSourceName?: string
): Promise<void> {
  const { orca } = context
  const ownRecord = focusedWorkspaceId ? history.byWorkspace[focusedWorkspaceId] : undefined
  const record = ownRecord ?? history.last
  let tooltip = DEFAULT_TOOLTIP

  if (ownRecord) {
    tooltip = `Open ${ownRecord.name}`
  } else if (record) {
    const isOtherWorkspace = !focusedWorkspaceId || history.last?.workspaceId !== focusedWorkspaceId
    if (isOtherWorkspace) {
      let sourceName = knownSourceName ?? history.last?.workspaceId ?? ''
      if (!knownSourceName) {
        try {
          const workspaces = knownWorkspaces ?? (await orca.host.call(
            'workspace.list',
            {},
            signal ? { signal } : {}
          )).workspaces
          sourceName = workspaces.find(workspace => workspace.id === history.last?.workspaceId)?.name ?? sourceName
        } catch (error) {
          orca.log(`Could not resolve the last workspace display name: ${String(error)}`)
        }
      }
      tooltip = `Open ${record.name} (from ${sourceName})`
    } else {
      tooltip = `Open ${record.name}`
    }
  }

  if (tooltip === state.current) return
  try {
    await orca.host.call('statusBar.update', { id: 'open-last', tooltip }, signal ? { signal } : {})
    state.current = tooltip
  } catch (error) {
    orca.log(`Could not update the workspace status bar item: ${String(error)}`)
  }
}

export function registerWorkspaceHandlers(context: WorkerContext): void {
  const { orca } = context
  let cachedMatch: { fingerprint: string; record: LastWorkspace } | undefined
  let cachedWorkspaceName: string | undefined
  let cachedWorkspaceId: string | undefined
  const tooltipState: TooltipState = { current: DEFAULT_TOOLTIP }
  let contextRevision = 0

  orca.panels.handle('panel.workspace', async (input, options) => {
    validatePanelInput(input)
    const stored = await orca.storage.get(LAST_WORKSPACE_KEY)
    const last = (await focusedPanelFile(context, options?.signal)) ?? (isLastWorkspace(stored) ? stored : undefined)
    if (!last) return { workspace: null, connections: [] }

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
    const revision = ++contextRevision
    const fingerprint = `${note.sha256.toLowerCase()}:${note.size}`
    const history = await readWorkspaceHistory(context)
    let match: LastWorkspace | null = null
    let workspaces: WorkspaceScanCandidate[] | undefined

    if (cachedMatch?.fingerprint === fingerprint
      && history.last?.workspaceId === cachedMatch.record.workspaceId
      && history.last.path === cachedMatch.record.path
      && history.last.name === cachedMatch.record.name
      && await fileExists(cachedMatch.record.path)) {
      match = { ...cachedMatch.record, at: Date.now() }
      cachedMatch = { fingerprint, record: match }
    }

    if (!match) {
      cachedMatch = undefined
      const result = await orca.host.call('workspace.list', {}, { signal })
      workspaces = result.workspaces
      match = await findMatchingWorkspaceFile(workspaces, note.workspaceId, {
        sha256: note.sha256,
        size: note.size
      })
      if (match) {
        cachedWorkspaceId = match.workspaceId
        cachedWorkspaceName = workspaces.find(workspace => workspace.id === match?.workspaceId)?.name
      }
    }

    if (match) {
      const changed = history.last?.workspaceId !== match.workspaceId
        || history.last?.path !== match.path
        || history.last?.name !== match.name
      cachedMatch = { fingerprint, record: match }
      history.last = match
      if (changed) orca.panels.post('panel.workspaceChanged', { name: match.name })
      if (note.workspaceId) {
        history.byWorkspace = limitWorkspaceRecords({
          ...history.byWorkspace,
          [note.workspaceId]: toWorkspaceFileRecord(match)
        })
      }
      await writeWorkspaceHistory(context, history)
    }

    const sourceName = cachedWorkspaceId === history.last?.workspaceId ? cachedWorkspaceName : undefined
    if (revision === contextRevision) {
      await updateOpenLastTooltip(context, note.workspaceId, history, tooltipState, signal, workspaces, sourceName)
    }
    return null
  })

  orca.events?.on('workspace.changed', async ({ context: focused }) => {
    const revision = ++contextRevision
    try {
      const history = await readWorkspaceHistory(context)
      if (revision !== contextRevision) return
      const sourceName = focused?.workspaceId && focused.workspaceId === history.last?.workspaceId
        ? focused.displayName
        : cachedWorkspaceId === history.last?.workspaceId ? cachedWorkspaceName : undefined
      await updateOpenLastTooltip(context, focused?.workspaceId, history, tooltipState, undefined, undefined, sourceName)
    } catch (error) {
      orca.log(`Could not refresh the workspace status bar item: ${String(error)}`)
    }
  })

  orca.commands?.register('open-last', (_args, { signal }) => openLastWorkspace(context, signal))
}
