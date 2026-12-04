import type { WorkerContext } from './context.ts'
import { requireConn } from './context.ts'
import { appError } from '../../shared/protocol.ts'

export function registerQueryHandlers(context: WorkerContext): void {
  const { orca, jobs } = context
  orca.panels.handle('query.start', (input, request) => jobs.start({
    conn: requireConn(input?.conn),
    consoleId: input.consoleId,
    sql: input.sql,
    maxRows: input.maxRows,
    confirmed: input.confirmed,
    panelId: request.panel.id
  }))

  orca.panels.handle('query.status', input => jobs.status(input.jobId))
  orca.panels.handle('query.cancel', async input => {
    await jobs.cancel(input.jobId)
    return null
  })
}
