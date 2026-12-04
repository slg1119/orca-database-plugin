import type { RawValue } from '../../../shared/model.ts'
import type { ExecOptions, ExecOutcome, ResolvedTarget, Session } from '../driver.ts'
import { CURRENT_SCHEMA_SQL, quoteIdent, requestedSchema } from './sql.ts'

const ROW_CHUNK_SIZE = 256
const memoryKeepers = new Map<string, import('node:sqlite').DatabaseSync>()
const savedAttachments = new Map<string, Map<string, string>>()

function valueOf(value: unknown): RawValue {
  if (typeof value === 'bigint') {
    return value >= BigInt(Number.MIN_SAFE_INTEGER) && value <= BigInt(Number.MAX_SAFE_INTEGER)
      ? Number(value)
      : value.toString()
  }
  if (value === null || typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
  if (value instanceof Uint8Array) return value
  return String(value)
}

function sqliteUnavailable(): Error {
  return new Error(`node:sqlite is unavailable in Node.js ${process.versions.node}. Use Orca's Electron 45 worker with Node.js 24 or newer.`)
}

function cancelled(): Error & { code: string } {
  return Object.assign(new Error('Query cancelled'), { code: 'cancelled' })
}

function attachmentCommand(sql: string, params: unknown[]): { kind: 'attach'; file: string; schema: string } | { kind: 'detach'; schema: string } | null {
  const identifier = '(?:"((?:""|[^"])*)"|`((?:``|[^`])*)`|\\[([^\\]]*)\\]|([\\w$]+))'
  const attach = new RegExp(`^\\s*ATTACH(?:\\s+DATABASE)?\\s+(?:'((?:''|[^'])*)'|"((?:""|[^"])*)"|(\\?)|([^\\s]+))\\s+AS\\s+${identifier}\\s*;?\\s*$`, 'i').exec(sql)
  if (attach) {
    const file = attach[1] !== undefined ? attach[1].replaceAll("''", "'")
      : attach[2] !== undefined ? attach[2].replaceAll('""', '"')
        : attach[3] === '?' ? params[0] : attach[4]
    const schema = attach[5] ?? attach[6] ?? attach[7] ?? attach[8]
    return typeof file === 'string' && schema ? { kind: 'attach', file, schema } : null
  }
  const detach = new RegExp(`^\\s*DETACH(?:\\s+DATABASE)?\\s+${identifier}\\s*;?\\s*$`, 'i').exec(sql)
  if (!detach) return null
  const schema = detach[1]?.replaceAll('""', '"') ?? detach[2]?.replaceAll('``', '`') ?? detach[3] ?? detach[4]
  return schema ? { kind: 'detach', schema } : null
}

export async function open(target: ResolvedTarget): Promise<Session> {
  if (!target.filePath) throw new Error('SQLite database file path is missing')

  let DatabaseSync: typeof import('node:sqlite').DatabaseSync
  try {
    ;({ DatabaseSync } = await import('node:sqlite'))
  } catch {
    throw sqliteUnavailable()
  }

  const database = new DatabaseSync(target.filePath, {
    readOnly: target.readOnly,
    timeout: target.connectTimeoutMs,
    enableForeignKeyConstraints: true
  })
  if (target.filePath.startsWith('file:orca-db-explorer-') && !memoryKeepers.has(target.filePath)) {
    memoryKeepers.set(target.filePath, new DatabaseSync(target.filePath, {
      timeout: target.connectTimeoutMs,
      enableForeignKeyConstraints: true
    }))
  }
  try {
    for (const [schema, file] of savedAttachments.get(target.filePath) ?? []) {
      database.prepare(`ATTACH DATABASE ? AS ${quoteIdent(schema)}`).run(file)
    }
  } catch (error) {
    database.close()
    throw error
  }
  if (target.readOnly) database.exec('PRAGMA query_only = ON')
  const versionRow = database.prepare('SELECT sqlite_version() AS version').get()
  const serverVersion = `SQLite ${String(versionRow?.version ?? 'unknown')}`
  let closed = false
  let currentSchema = 'main'
  let cancelRequested = false

  return {
    get serverVersion() { return serverVersion },
    get closed() { return closed },
    async execute(sql: string, options: ExecOptions): Promise<ExecOutcome> {
      if (closed) throw new Error('SQLite session is closed')
      cancelRequested = false

      if (sql === CURRENT_SCHEMA_SQL) {
        return { kind: 'rows', columns: [{ name: 'schema', type: 'TEXT' }], rows: [[currentSchema]], truncated: false }
      }
      const nextSchema = requestedSchema(sql)
      if (nextSchema !== undefined) {
        currentSchema = nextSchema
        return { kind: 'ok' }
      }

      const statement = database.prepare(sql)
      const columns = statement.columns().map(column => ({ name: column.name, type: column.type ?? 'unknown' }))
      if (columns.length === 0) {
        const result = statement.run(...(options.params ?? []) as import('node:sqlite').SQLInputValue[])
        const affected = Number(result.changes)
        const command = attachmentCommand(sql, options.params ?? [])
        if (command && target.filePath) {
          const attachments = savedAttachments.get(target.filePath) ?? new Map<string, string>()
          if (command.kind === 'attach') attachments.set(command.schema, command.file)
          else attachments.delete(command.schema)
          if (attachments.size) savedAttachments.set(target.filePath, attachments)
          else savedAttachments.delete(target.filePath)
        }
        return affected > 0 ? { kind: 'update', affected } : { kind: 'ok' }
      }

      statement.setReturnArrays(true)
      statement.setReadBigInts(true)
      const iterator = statement.iterate(...(options.params ?? []) as import('node:sqlite').SQLInputValue[]) as unknown as Iterator<unknown[]>
      const rows: RawValue[][] = []
      const maxRows = Math.max(0, Math.floor(options.maxRows))
      let finished = false
      let truncated = false
      try {
        while (rows.length < maxRows) {
          if (cancelRequested) throw cancelled()
          const next = iterator.next()
          if (next.done) {
            finished = true
            break
          }
          rows.push(next.value.map(valueOf))
          if (rows.length % ROW_CHUNK_SIZE === 0) await new Promise<void>(resolve => setImmediate(resolve))
        }
        if (!finished) {
          if (cancelRequested) throw cancelled()
          truncated = !iterator.next().done
        }
        return { kind: 'rows', columns, rows, truncated }
      } finally {
        iterator.return?.()
      }
    },
    async cancel() {
      cancelRequested = true
    },
    async close() {
      if (closed) return
      closed = true
      database.close()
    }
  }
}
