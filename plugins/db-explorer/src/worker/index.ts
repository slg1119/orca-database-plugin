// Worker entry (spec §3, §6). Orca calls the default export once when the worker starts.
// Each handler group lives in ./handlers/ and registers itself here.
import type { OrcaWorkerApi } from 'orca/worker'
import '../shared/protocol.ts'
import { createCredentials } from './credentials.ts'
import { ExportStore } from './exports.ts'
import { registerHandlers } from './handlers/index.ts'
import { JobRunner } from './jobs.ts'
import { ResultStore } from './results.ts'
import { SessionManager } from './sessions.ts'
import type { WorkerContext } from './handlers/context.ts'

export const VERSION = '1.5.4'

let currentContext: WorkerContext | undefined

export default function activate(orca: OrcaWorkerApi): void {
  const credentials = createCredentials(orca)
  const sessions = new SessionManager(orca, { credentials })
  const results = new ResultStore()
  const jobs = new JobRunner(orca, sessions, results)
  const context: WorkerContext = {
    orca,
    credentials,
    sessions,
    jobs,
    results,
    exports: new ExportStore(),
    tableDetails: new Map()
  }
  currentContext = context
  orca.panels.handle('app.ping', () => ({ ok: true as const, version: VERSION }))
  registerHandlers(context)
}

export async function deactivate(): Promise<void> {
  const context = currentContext
  currentContext = undefined
  if (!context) return
  await context.jobs.closeAll()
  await context.sessions.closeAll()
}
