import type { Driver, DriverModule } from './driver.ts'
import type { DriverId } from '../../shared/model.ts'

const cache = new Map<DriverId, Promise<Driver>>()
const testDrivers = new Map<DriverId, Driver>()

export function registerDriverForTests(id: DriverId, driver: Driver): void {
  testDrivers.set(id, driver)
  cache.delete(id)
}

export async function loadDriver(id: DriverId): Promise<Driver> {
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
