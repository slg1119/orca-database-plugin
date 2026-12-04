import type { ObjectKind } from '../../shared/model.ts'
import { appError, LIMITS } from '../../shared/protocol.ts'
import type { WorkerContext } from './context.ts'
import { requireConn } from './context.ts'

function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) throw appError('invalid', `${label} is required`)
  return value
}

export function registerMetaHandlers(context: WorkerContext): void {
  const { orca, sessions } = context
  orca.panels.handle('meta.schemas', async input => {
    const conn = requireConn(input?.conn)
    return sessions.withMeta(conn, (session, driver) => driver.introspect.schemas(session))
  })

  orca.panels.handle('meta.objects', async input => {
    const conn = requireConn(input?.conn)
    const schema = requiredText(input?.schema, 'Schema')
    return sessions.withMeta(conn, (session, driver) => driver.introspect.objects(session, schema))
  })

  orca.panels.handle('meta.columns', async input => {
    const conn = requireConn(input?.conn)
    const schema = requiredText(input?.schema, 'Schema')
    const table = requiredText(input?.table, 'Table')
    const detail = await sessions.withMeta(conn, (session, driver) => driver.introspect.columns(session, { schema, table }))
    context.tableDetails.set(`${conn.id}\u0000${schema}\u0000${table}`, { expiresAt: Date.now() + 60_000, value: detail })
    return detail
  })

  orca.panels.handle('meta.ddl', async input => {
    const conn = requireConn(input?.conn)
    const schema = requiredText(input?.schema, 'Schema')
    const name = requiredText(input?.name, 'Object name')
    if (!['table', 'view', 'matview'].includes(input.kind)) throw appError('invalid', 'Object kind is invalid')
    return sessions.withMeta(conn, async (session, driver) => ({
      ddl: await driver.introspect.ddl(session, schema, name, input.kind as ObjectKind)
    }))
  })

  orca.panels.handle('meta.completion', async input => {
    const conn = requireConn(input?.conn)
    return sessions.withMeta(conn, async (session, driver) => {
      const schemas = conn.schemas ?? (await driver.introspect.schemas(session)).schemas.filter(schema => !schema.isSystem).map(schema => schema.name)
      return { schemas: await driver.introspect.completion(session, schemas, LIMITS.completionMaxTables) }
    })
  })
}
