import { stat } from 'node:fs/promises'
import { isAbsolute, relative, sep } from 'node:path'
import { appError } from '../../shared/protocol.ts'
import type { WorkerContext } from './context.ts'
import {
  findMatchingWorkspaceFile,
  type WorkspaceFileMatch,
  type WorkspaceFileRecord,
  type WorkspaceScanCandidate
} from '../workspace-scan.ts'

const LAST_WORKSPACE_KEY = 'lastWorkspace'
const LAST_WORKSPACE_BY_WORKSPACE_KEY = 'lastWorkspaceByWorkspace'
const MAX_WORKSPACE_RECORDS = 50
const MAX_DOCUMENT_BYTES = 64 * 1024 * 1024
const DEFAULT_TOOLTIP = 'Open last database workspace'
const OPEN_LAST_NOTICE = 'No database workspace yet. Create one from the + menu: New database workspace.'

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

async function showNoWorkspace(context: WorkerContext, signal: AbortSignal): Promise<void> {
  await context.orca.host.call('notifications.show', {
    title: 'DB Explorer',
    body: OPEN_LAST_NOTICE
  }, { signal })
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
    await showNoWorkspace(context, signal)
    return
  }

  if (focusedWorkspaceId) {
    try {
      await orca.host.call('editor.open', { workspaceId: focusedWorkspaceId, path: stored.path }, { signal })
      return
    } catch {
      // Orca may reject opening an external file in the focused workspace; use the owning one.
    }
  }

  const { workspaces } = await orca.host.call('workspace.list', {}, { signal })
  const workspace = workspaces.find(item => item.id === stored.workspaceId)
  if (!workspace) {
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
      cachedMatch = { fingerprint, record: match }
      history.last = match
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
