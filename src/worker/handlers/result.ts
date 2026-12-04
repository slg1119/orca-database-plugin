import type { WorkerContext } from './context.ts'

export function registerResultHandlers(context: WorkerContext): void {
  const { orca, results, jobs } = context
  orca.panels.handle('result.page', input => results.page(input.resultId, input))
  orca.panels.handle('result.cell', input => results.cell(input.resultId, input.row, input.col, input.sort, input.filter))
  orca.panels.handle('result.release', input => {
    results.release(input.resultId)
    jobs.forgetResult(input.resultId)
    return null
  })
}
