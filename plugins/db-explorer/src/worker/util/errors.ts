import { appError } from '../../shared/protocol.ts'
import type { Driver, DriverErrorInfo } from '../drivers/driver.ts'

export function describeDriverError(driver: Driver, error: unknown): DriverErrorInfo {
  try {
    return driver.describeError(error)
  } catch {
    return { code: 'driver', message: error instanceof Error ? error.message : String(error) }
  }
}

export const MISSING_USER_MESSAGE = 'The database user is not set on this machine. Open the connection settings and enter it under Personal'

export function mapDriverError(
  driver: Driver,
  error: unknown,
  options: { hasPassword: boolean; hasUser?: boolean; stage?: string } = { hasPassword: false }
): Error & { code: string } {
  const info = describeDriverError(driver, error)
  if (info.code === 'auth_failed' && !options.hasPassword) {
    return appError('needs_password', 'Enter the database password and try again')
  }
  // With no user, drivers log in as the OS account; once a password is set, asking again would only repeat that.
  if (info.code === 'auth_failed' && options.hasUser === false) {
    return appError('invalid', `${MISSING_USER_MESSAGE} (${info.message})`)
  }
  const code = info.code === 'auth_failed' ? 'auth_failed' : info.code
  const message = options.stage ? `${options.stage}: ${info.message}` : info.message
  return appError(code, message)
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
