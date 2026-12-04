import { isAbsolute, resolve } from 'node:path'

/** Resolve shared SQLite paths from the active Orca workspace. */
export function resolveSqliteFile(file: string, workspaceRoot: string): string {
  if (file === ':memory:') return file
  return resolve(isAbsolute(file) ? file : resolve(workspaceRoot, file))
}
