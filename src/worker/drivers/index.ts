import type { Driver, DriverModule } from './driver.ts'
import type { ConnectionConfig, DriverId, SqlDriverId } from '../../shared/model.ts'
import type { ResolvedTarget } from './driver.ts'
import type { NoSqlDriver, NoSqlDriverId } from '../nosql/driver.ts'

const cache = new Map<DriverId, Promise<Driver>>()
const testDrivers = new Map<SqlDriverId, Driver>()

export function registerDriverForTests(id: SqlDriverId, driver: Driver): void {
  testDrivers.set(id, driver)
  cache.delete(id)
}

export async function loadDriver(id: SqlDriverId): Promise<Driver> {
  const testDriver = testDrivers.get(id)
  if (testDriver) return testDriver
  const cached = cache.get(id)
  if (cached) return cached

  const load = async (): Promise<Driver> => {
    let module: DriverModule
    switch (id) {
      case 'postgres': module = await import('./pg.ts'); break
      case 'mysql': module = await import('./mysql.ts'); break
      case 'oracle': module = await import('./oracle.ts'); break
      case 'sqlite': module = await import('./sqlite.ts'); break
      case 'sqlserver': module = await import('./sqlserver.ts'); break
      case 'clickhouse': module = await import('./clickhouse.ts'); break
    }
    if (module.default.id !== id) throw new Error(`Driver module ${id} exported ${module.default.id}`)
    return module.default
  }

  const pending = load()
  cache.set(id, pending)
  try {
    return await pending
  } catch (error) {
    cache.delete(id)
    throw error
  }
}

export async function loadNoSqlDriver(id: NoSqlDriverId): Promise<NoSqlDriver> {
  switch (id) {
    case 'redis': {
      const module = await import('../nosql/redis-driver.ts')
      return { id, open: module.openRedis, describeError: module.describeRedisError }
    }
    case 'mongodb': {
      const module = await import('../nosql/mongodb-driver.ts')
      return { id, open: module.openMongo, describeError: module.describeMongoError }
    }
  }
}

export async function openNoSqlConnection(conn: ConnectionConfig, target: ResolvedTarget) {
  if (conn.driver !== 'redis' && conn.driver !== 'mongodb') throw new Error('Connection is not a NoSQL driver')
  const driver = await loadNoSqlDriver(conn.driver)
  return { driver, connection: await driver.open(target, conn) }
}
