import { createHash } from 'node:crypto'
import { lstat, opendir, readFile, stat } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'

const MAX_DEPTH = 4
const MAX_ENTRIES_PER_WORKSPACE = 5_000
const SCAN_BUDGET_MS = 2_000
const SKIPPED_DIRECTORIES = new Set(['node_modules', '.git', '.orca', 'dist', 'build', 'target', '.venv'])

export type WorkspaceScanCandidate = {
  id: string
  name: string
  path: string
  hostId: string | null
}

export type WorkspaceFingerprint = { sha256: string; size: number }

export type WorkspaceFileRecord = {
  path: string
  name: string
  at: number
}

export type WorkspaceFileMatch = WorkspaceFileRecord & { workspaceId: string }

type ScannedFile = { path: string; mtimeMs: number }

function isWslPath(path: string): boolean {
  const lower = path.toLowerCase()
  return lower.startsWith('\\\\wsl.localhost\\')
    || lower.startsWith('\\\\wsl$\\')
    || lower.startsWith('//wsl.localhost/')
}

export function isLocalWorkspace(workspace: WorkspaceScanCandidate): boolean {
  return (workspace.hostId === 'local' || workspace.hostId === null) && !isWslPath(workspace.path)
}

async function scanWorkspace(
  workspace: WorkspaceScanCandidate,
  fingerprint: WorkspaceFingerprint,
  deadline: number
): Promise<ScannedFile | null> {
  const root = resolve(workspace.path)
  try {
    const rootInfo = await lstat(root)
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) return null
  } catch {
    return null
  }

  let entriesScanned = 0
  let newest: ScannedFile | null = null

  async function visit(directoryPath: string, depth: number): Promise<void> {
    if (depth > MAX_DEPTH || Date.now() >= deadline || entriesScanned >= MAX_ENTRIES_PER_WORKSPACE) return
    let directory
    try {
      directory = await opendir(directoryPath)
    } catch {
      return
    }

    try {
      for await (const entry of directory) {
        if (Date.now() >= deadline || entriesScanned >= MAX_ENTRIES_PER_WORKSPACE) return
        entriesScanned++
        if (entry.isSymbolicLink()) continue

        const entryPath = join(directoryPath, entry.name)
        if (entry.isDirectory()) {
          if (depth < MAX_DEPTH && !SKIPPED_DIRECTORIES.has(entry.name)) {
            await visit(entryPath, depth + 1)
          }
          continue
        }
        if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.orcadb')) continue

        try {
          const fileInfo = await stat(entryPath)
          if (!fileInfo.isFile() || fileInfo.size !== fingerprint.size) continue
          const bytes = await readFile(entryPath)
          const hash = createHash('sha256').update(bytes).digest('hex')
          if (hash !== fingerprint.sha256.toLowerCase()) continue
          if (!newest || fileInfo.mtimeMs > newest.mtimeMs) {
            newest = { path: resolve(entryPath), mtimeMs: fileInfo.mtimeMs }
          }
        } catch {
          // Files may disappear or become unreadable while the workspace is scanned.
        }
      }
    } catch {
      // An unreadable directory does not prevent searching its workspace's other directories.
    }
  }

  await visit(root, 0)
  return newest
}

export async function findMatchingWorkspaceFile(
  workspaces: WorkspaceScanCandidate[],
  focusedWorkspaceId: string | undefined,
  fingerprint: WorkspaceFingerprint
): Promise<WorkspaceFileMatch | null> {
  const startedAt = Date.now()
  const deadline = startedAt + SCAN_BUDGET_MS
  const localWorkspaces = workspaces.filter(isLocalWorkspace)
  const ordered = focusedWorkspaceId
    ? [
      ...localWorkspaces.filter(workspace => workspace.id === focusedWorkspaceId),
      ...localWorkspaces.filter(workspace => workspace.id !== focusedWorkspaceId)
    ]
    : localWorkspaces

  for (const workspace of ordered) {
    if (Date.now() >= deadline) break
    const match = await scanWorkspace(workspace, fingerprint, deadline)
    if (match) {
      return {
        workspaceId: workspace.id,
        path: match.path,
        name: basename(match.path),
        at: Date.now()
      }
    }
  }
  return null
}
