import type { WorkerContext } from './context.ts'
import { registerConnHandlers } from './conn.ts'
import { registerConsoleHandlers } from './console.ts'
import { registerExportHandlers } from './export.ts'
import { registerMetaHandlers } from './meta.ts'
import { registerNoSqlHandlers } from './nosql.ts'
import { registerQueryHandlers } from './query.ts'
import { registerResultHandlers } from './result.ts'
import { registerTableHandlers } from './table.ts'
import { registerWorkspaceHandlers } from './workspace.ts'

export function registerHandlers(context: WorkerContext): void {
  registerConnHandlers(context)
  registerMetaHandlers(context)
  registerNoSqlHandlers(context)
  registerConsoleHandlers(context)
  registerQueryHandlers(context)
  registerResultHandlers(context)
  registerTableHandlers(context)
  registerExportHandlers(context)
  registerWorkspaceHandlers(context)
}
