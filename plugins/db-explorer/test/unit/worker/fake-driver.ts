import type { Column, CompletionSchema, ConnectionConfig, RawValue } from '../../../src/shared/model.ts'
import type {
  Driver,
  DriverErrorInfo,
  ExecOutcome,
  ExecOptions,
  ResolvedTarget,
  Session,
  TablePageQuery,
  TableQuery
} from '../../../src/worker/drivers/driver.ts'

export type FakeDriverOptions = {
  openError?: Error
  countError?: Error
  estimate?: number | null
  rowsBySql?: Record<string, RawValue[][]>
  tableRows?: RawValue[][]
  tableRowCount?: number
  tableRowFactory?: (index: number) => RawValue[]
  completion?: CompletionSchema
  blockSql?: string
}

export class FakeDriver implements Driver {
  readonly id = 'postgres' as const
  readonly dialect = 'postgres' as const
  readonly defaultPort = 5432
  readonly columns: Column[] = [{ name: 'id', type: 'int', isPrimaryKey: true }, { name: 'label', type: 'text' }]
  readonly calls: { sql: string; options: ExecOptions }[] = []
  readonly targets: ResolvedTarget[] = []
  readonly sessions: FakeSession[] = []
  readonly pageQueries: TablePageQuery[] = []
  readonly countQueries: TableQuery[] = []
  readonly introspect = {
    schemas: async () => ({ schemas: [{ name: 'public', isSystem: false }], current: 'public' }),
    objects: async () => ({ tables: [{ name: 'users' }], views: [], matviews: [] }),
    columns: async () => {
      const primaryColumns = this.columns.filter(column => column.isPrimaryKey).map(column => column.name)
      return {
        columns: this.columns.map((column, index) => ({ ...column, ordinal: index + 1 })),
        indexes: primaryColumns.length
          ? [{ name: 'users_pkey', columns: primaryColumns, unique: true, primary: true }]
          : [],
        foreignKeys: []
      }
    },
    ddl: async () => 'CREATE TABLE users (id int, label text)',
    completion: async () => this.options.completion ?? ({ public: { users: ['id', 'label'] } }),
    estimatedCount: async () => this.options.estimate ?? null
  }
  options: FakeDriverOptions = {}
  currentSchema = 'public'

  setOptions(options: FakeDriverOptions): void {
    this.options = options
  }

  async open(target: ResolvedTarget): Promise<Session> {
    this.targets.push(target)
    if (this.options.openError) throw this.options.openError
    const session = new FakeSession(this)
    this.sessions.push(session)
    return session
  }

  describeError(error: unknown): DriverErrorInfo {
    const value = error as { code?: string; position?: number; message?: string } | null
    const code = value?.code
    const allowed = ['auth_failed', 'network', 'tls', 'cancelled'] as const
    return {
      code: allowed.includes(code as typeof allowed[number]) ? code as typeof allowed[number] : 'driver',
      message: value?.message ?? String(error),
      ...(value?.position !== undefined ? { position: value.position } : {})
    }
  }

  quoteIdent(name: string): string {
    return `"${name.replaceAll('"', '""')}"`
  }

  pageSql(query: TablePageQuery): { sql: string; params: unknown[] } {
    this.pageQueries.push(query)
    return { sql: 'TABLE_PAGE', params: [] }
  }

  countSql(query: TableQuery): { sql: string; params: unknown[] } {
    this.countQueries.push(query)
    return { sql: 'COUNT', params: [] }
  }

  setSchemaSql(schema: string): string {
    return `SET_SCHEMA ${schema}`
  }

  get currentSchemaSql(): string {
    return 'CURRENT_SCHEMA'
  }
}

export class FakeSession implements Session {
  readonly serverVersion = 'PostgreSQL fake 1.0'
  closed = false
  closeCount = 0
  private cancelWaiter: (() => void) | undefined

  constructor(private readonly driver: FakeDriver) {}

  async execute(sql: string, options: ExecOptions): Promise<ExecOutcome> {
    this.driver.calls.push({ sql, options })
    if (this.closed) throw new Error('session closed')
    if (sql === this.driver.options.blockSql) {
      await new Promise<void>(resolve => { this.cancelWaiter = resolve })
      throw Object.assign(new Error('Query cancelled'), { code: 'cancelled' })
    }
    if (sql === 'FAIL' || sql.includes('FAIL')) {
      throw Object.assign(new Error('syntax error near FAIL'), { code: 'driver', position: 2 })
    }
    if (sql === 'COUNT') {
      if (this.driver.options.countError) throw this.driver.options.countError
      return { kind: 'rows', columns: [{ name: 'count', type: 'int' }], rows: [[this.driver.options.tableRows?.length ?? 17]], truncated: false }
    }
    if (sql === 'TABLE_PAGE') {
      const query = this.driver.pageQueries.at(-1)!
      const rows = this.driver.options.tableRows ?? [[1, 'one'], [2, 'two']]
      const rowCount = this.driver.options.tableRowCount ?? rows.length
      const pageRows = this.driver.options.tableRowFactory
        ? Array.from({ length: Math.max(0, Math.min(query.limit, rowCount - query.offset)) }, (_, index) =>
          this.driver.options.tableRowFactory!(query.offset + index))
        : rows.slice(query.offset, query.offset + query.limit)
      return { kind: 'rows', columns: this.driver.columns, rows: pageRows, truncated: false }
    }
    if (sql === 'CURRENT_SCHEMA') return { kind: 'rows', columns: [{ name: 'schema', type: 'text' }], rows: [[this.driver.currentSchema]], truncated: false }
    if (sql.startsWith('SET_SCHEMA ')) {
      this.driver.currentSchema = sql.slice('SET_SCHEMA '.length)
      return { kind: 'ok' }
    }
    if (sql.startsWith('SELECT') || sql === 'EXPORT') {
      const rows = this.driver.options.rowsBySql?.[sql]
      return { kind: 'rows', columns: this.driver.columns, rows: rows ?? [[1, 'one'], [2, 'two']], truncated: false }
    }
    return { kind: 'ok' }
  }

  async cancel(): Promise<void> {
    this.cancelWaiter?.()
  }

  async close(): Promise<void> {
    this.closeCount++
    this.closed = true
  }
}

export const fakeConnection: ConnectionConfig = {
  id: 'c-test', name: 'Test database', driver: 'postgres', host: '127.0.0.1', port: 5432, database: 'test'
}
