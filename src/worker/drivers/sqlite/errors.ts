import type { DriverErrorInfo } from '../driver.ts'

type ErrorShape = { code?: unknown; message?: unknown }

export function describeError(error: unknown): DriverErrorInfo {
  const value = (typeof error === 'object' && error !== null ? error : {}) as ErrorShape
  const message = typeof value.message === 'string' ? value.message : String(error ?? 'Unknown SQLite error')
  if (value.code === 'SQLITE_INTERRUPT' || /query cancelled/i.test(message)) {
    return { code: 'cancelled', message: 'Query cancelled' }
  }
  return { code: 'driver', message }
}
