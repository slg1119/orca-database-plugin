import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync } from 'node:fs'
import net from 'node:net'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { mockHost, mountWorker } from 'orca/testing'
import type { WorkerModule } from 'orca/testing'
import type { ConnectionConfig, SqlDriverId } from '../../src/shared/model.ts'
import type { Connection as SshConnection, Server as SshServer, ServerChannel, TcpipRequestInfo } from 'ssh2'

const pluginRoot = fileURLToPath(new URL('../..', import.meta.url))
type NetworkDriverId = Exclude<SqlDriverId, 'sqlite'>
const driverSource: Record<NetworkDriverId, string> = {
  postgres: 'src/worker/drivers/pg.ts',
  mysql: 'src/worker/drivers/mysql.ts',
  oracle: 'src/worker/drivers/oracle.ts',
  sqlserver: 'src/worker/drivers/sqlserver.ts',
  clickhouse: 'src/worker/drivers/clickhouse.ts'
}
const databases: Record<NetworkDriverId, { user: string; password: string; host: string; port: number; database: string; sql: string }> = {
  postgres: { user: 'dbx', password: 'dbx', host: '127.0.0.1', port: 55432, database: 'dbx', sql: 'SELECT 1 AS value' },
  mysql: { user: 'dbx', password: 'dbx', host: '127.0.0.1', port: 53306, database: 'dbx', sql: 'SELECT 1 AS value' },
  oracle: { user: 'dbx', password: 'dbx', host: '127.0.0.1', port: 51521, database: 'FREEPDB1', sql: 'SELECT 1 AS value FROM dual' },
  sqlserver: { user: 'sa', password: 'dbxStrong!Pass123', host: '127.0.0.1', port: 51433, database: 'master', sql: 'SELECT 1 AS value' },
  clickhouse: { user: 'dbx', password: 'dbx', host: '127.0.0.1', port: 58123, database: 'dbx', sql: 'SELECT 1 AS value' }
}

let builtWorker: Promise<WorkerModule> | undefined
function loadBuiltWorker(): Promise<WorkerModule> {
  builtWorker ??= (async () => {
    execFileSync(process.execPath, ['build.mjs'], { cwd: pluginRoot, stdio: 'pipe' })
    const moduleUrl = pathToFileURL(`${pluginRoot}/dist/worker.mjs`).href
    return await import(moduleUrl) as WorkerModule
  })()
  return builtWorker
}

async function waitForJob(mounted: Awaited<ReturnType<typeof mountWorker>>, jobId: string) {
  for (let attempt = 0; attempt < 1000; attempt++) {
    const state = await mounted.request('query.status', { jobId })
    if (state.state !== 'running') return state
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`Timed out waiting for query job ${jobId}`)
}

for (const driver of ['postgres', 'mysql', 'oracle', 'sqlserver', 'clickhouse'] as const) {
  const available = process.env.DB_IT === '1' && existsSync(`${pluginRoot}/${driverSource[driver]}`)
  test(`real ${driver} handlers connect, introspect and execute`, { skip: !available }, async () => {
    const worker = await loadBuiltWorker()
    const mounted = await mountWorker(worker, { host: mockHost() })
    const config = databases[driver]
    const conn: ConnectionConfig = {
      id: `it-${driver}`,
      name: `${driver} integration`,
      driver,
      host: config.host,
      port: config.port,
      database: config.database
    }
    try {
      await mounted.request('conn.setSessionPassword', { connId: conn.id, password: config.password, save: false })
      await mounted.request('conn.saveLocal', { connId: conn.id, local: { user: config.user }, secrets: {} })
      const tested = await mounted.request('conn.test', { conn })
      assert.ok(tested.serverVersion)
      assert.ok(tested.latencyMs >= 0)
      const schemas = await mounted.request('meta.schemas', { conn })
      assert.ok(schemas.schemas.some(schema => schema.name))
      await mounted.request('console.open', { conn, consoleId: `${conn.id}-console` })
      const { jobId } = await mounted.request('query.start', {
        conn, consoleId: `${conn.id}-console`, sql: `${config.sql};`, maxRows: 100, confirmed: true
      })
      const state = await waitForJob(mounted, jobId)
      assert.equal(state.state, 'done')
      assert.equal(state.statements[0]?.outcome?.kind, 'rows')
      await mounted.request('console.close', { consoleId: `${conn.id}-console` })
    } finally {
      await mounted.deactivate()
    }
  })
}

const sshPostgresAvailable = process.env.DB_IT === '1' && existsSync(`${pluginRoot}/${driverSource.postgres}`)
test('PostgreSQL worker queries through an in-process SSH forwarding server', { skip: !sshPostgresAvailable }, async () => {
  const require = createRequire(import.meta.url)
  const { Server } = require('ssh2') as typeof import('ssh2')
  const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const hostKey = privateKey.export({ format: 'pem', type: 'pkcs1' })
  const server = new Server({ hostKeys: [hostKey] })
  server.on('connection', (connection: SshConnection) => {
    connection.on('error', error => {
      assert.equal((error as Error & { code?: number }).code, 3, 'an untrusted first-use host key aborts during key exchange')
    })
    connection.on('authentication', context => {
      if (context.method === 'password' && context.username === 'tunnel' && context.password === 'tunnel') context.accept()
      else context.reject()
    })
    connection.on('ready', () => {
      connection.on('tcpip', (accept: () => ServerChannel, _reject: (reason?: Error) => void, info: TcpipRequestInfo) => {
        const channel = accept()
        const upstream = net.connect(info.destPort, info.destIP)
        upstream.once('error', () => channel.destroy())
        channel.once('error', () => upstream.destroy())
        channel.pipe(upstream).pipe(channel)
      })
    })
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })

  const address = server.address()
  assert.ok(address && typeof address !== 'string')
  const worker = await loadBuiltWorker()
  const mounted = await mountWorker(worker, { host: mockHost() })
  const conn: ConnectionConfig = {
    id: 'it-postgres-ssh', name: 'postgres through local ssh', driver: 'postgres',
    host: '127.0.0.1', port: 55432, database: 'dbx',
    ssh: { host: '127.0.0.1', port: address.port }
  }
  try {
    await mounted.request('conn.setSessionPassword', { connId: conn.id, password: 'dbx', save: false })
    await mounted.request('conn.saveLocal', {
      connId: conn.id,
      local: { user: 'dbx', ssh: { user: 'tunnel', auth: 'password' } },
      secrets: { sshPassword: 'tunnel' }
    })
    const tested = await mounted.request('conn.test', { conn })
    assert.ok(tested.serverVersion)
    const schemas = await mounted.request('meta.schemas', { conn })
    assert.ok(schemas.schemas.some(schema => schema.name))
  } finally {
    await mounted.deactivate()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
