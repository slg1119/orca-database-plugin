import { appError } from '../../shared/protocol.ts'
import type { WorkerContext } from './context.ts'
import { requireConn } from './context.ts'

function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) throw appError('invalid', `${label} is required`)
  return value
}

async function currentSchema(session: import('../drivers/driver.ts').Session, driver: import('../drivers/driver.ts').Driver): Promise<string | null> {
  const outcome = await session.execute(driver.currentSchemaSql, { maxRows: 1 })
  if (outcome.kind !== 'rows') return null
  const value = outcome.rows[0]?.[0]
  return value === null || value === undefined ? null : String(value)
}

function driverFailure(driver: import('../drivers/driver.ts').Driver, error: unknown): Error {
  if (error && typeof error === 'object' && (error as { code?: unknown }).code === 'action_failed') return error as Error
  const info = driver.describeError(error)
  return appError(info.code, info.message)
}

export function registerConsoleHandlers(context: WorkerContext): void {
  const { orca, sessions } = context
  orca.panels.handle('console.open', async input => {
    const conn = requireConn(input?.conn)
    const consoleId = requiredText(input?.consoleId, 'Console id')
    const opened = await sessions.console(conn, consoleId)
    try {
      return { currentSchema: await currentSchema(opened.session, opened.driver) }
    } catch (error) {
      throw driverFailure(opened.driver, error)
    } finally {
      sessions.markConsoleIdle(consoleId)
    }
  })

  orca.panels.handle('console.setSchema', async input => {
    const conn = requireConn(input?.conn)
    const consoleId = requiredText(input?.consoleId, 'Console id')
    const schema = requiredText(input?.schema, 'Schema')
    const opened = await sessions.console(conn, consoleId)
    try {
      await opened.session.execute(opened.driver.setSchemaSql(schema), { maxRows: 1 })
      return { currentSchema: await currentSchema(opened.session, opened.driver) }
    } catch (error) {
      throw driverFailure(opened.driver, error)
    } finally {
      sessions.markConsoleIdle(consoleId)
    }
  })

  orca.panels.handle('console.close', async input => {
    await sessions.closeConsole(requiredText(input?.consoleId, 'Console id'))
    return null
  })
}
