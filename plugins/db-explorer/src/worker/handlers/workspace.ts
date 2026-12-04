import { stat } from 'node:fs/promises'
import { isAbsolute, relative } from 'node:path'
import { appError } from '../../shared/protocol.ts'
import type { WorkerContext } from './context.ts'
import { findMatchingWorkspaceFile, type WorkspaceFileMatch } from '../workspace-scan.ts'

const LAST_WORKSPACE_KEY = 'lastWorkspace'
const MAX_DOCUMENT_BYTES = 64 * 1024 * 1024
const OPEN_LAST_NOTICE = 'No database workspace yet. Create one from the + menu: New database workspace.'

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

  orca.panels.handle('workspace.noteOpened', async (input, { signal }) => {
    const note = validateNoteOpenedInput(input)
    const fingerprint = `${note.sha256.toLowerCase()}:${note.size}`
    let match: LastWorkspace | null = null

    if (cachedMatch?.fingerprint === fingerprint) {
      const stored = await orca.storage.get(LAST_WORKSPACE_KEY)
      if (isLastWorkspace(stored)
        && stored.workspaceId === cachedMatch.record.workspaceId
        && stored.path === cachedMatch.record.path
        && stored.name === cachedMatch.record.name) {
        match = { ...cachedMatch.record, at: Date.now() }
        cachedMatch = { fingerprint, record: match }
        await orca.storage.set(LAST_WORKSPACE_KEY, match)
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
      if (match) {
        cachedMatch = { fingerprint, record: match }
        await orca.storage.set(LAST_WORKSPACE_KEY, match)
      }
    }

    const last = match ?? await orca.storage.get(LAST_WORKSPACE_KEY)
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
