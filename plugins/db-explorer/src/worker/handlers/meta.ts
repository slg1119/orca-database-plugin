import type { CompletionSchema, ObjectKind } from '../../shared/model.ts'
import { appError, LIMITS } from '../../shared/protocol.ts'
import type { WorkerContext } from './context.ts'
import { requireConn } from './context.ts'

function requiredText(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value) throw appError('invalid', `${label} is required`)
  return value
}

function boundedCompletion(completion: CompletionSchema): { schemas: CompletionSchema } {
  const schemas: CompletionSchema = Object.create(null)
  const tableCounts = new Map<string, number>()
  let schemaCount = 0
  let bytes = Buffer.byteLength('{"schemas":{}}')

  schemaLoop: for (const [schema, tables] of Object.entries(completion)) {
    for (const [table, columns] of Object.entries(tables)) {
      const tableCount = tableCounts.get(schema) ?? 0
      const tableEntryBytes = Buffer.byteLength(JSON.stringify(table)) + 1 + Buffer.byteLength(JSON.stringify(columns))
      const additionalBytes = tableCount === 0
        ? (schemaCount > 0 ? 1 : 0) + Buffer.byteLength(JSON.stringify(schema)) + 3 + tableEntryBytes
        : 1 + tableEntryBytes
      if (bytes + additionalBytes > LIMITS.answerBudgetBytes) break schemaLoop

      if (tableCount === 0) {
        schemas[schema] = Object.create(null)
        schemaCount++
      }
      schemas[schema]![table] = columns
      tableCounts.set(schema, tableCount + 1)
      bytes += additionalBytes
    }
  }
  return { schemas }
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
      const completion = await driver.introspect.completion(session, schemas, LIMITS.completionMaxTables)
      return boundedCompletion(completion)
    })
  })
}
