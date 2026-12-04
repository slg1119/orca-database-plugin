import { DEFAULT_PORTS, type ConnectionConfig, type DriverId } from '../../shared/model.ts'

export type ConnectionErrors = Partial<Record<'name' | 'host' | 'port' | 'database' | 'sshHost' | 'sshPort', string>>

export function changeDriver(conn: ConnectionConfig, driver: DriverId): ConnectionConfig {
  const port = conn.port === DEFAULT_PORTS[conn.driver] ? DEFAULT_PORTS[driver] : conn.port
  const defaultDatabase: Partial<Record<DriverId, string>> = {
    postgres: 'postgres', sqlserver: 'master', clickhouse: 'default'
  }
  const currentDefault = defaultDatabase[conn.driver]
  const database = currentDefault !== undefined && conn.database === currentDefault
    ? defaultDatabase[driver]
    : conn.database
  return { ...conn, driver, port, ...(database !== undefined ? { database } : { database: undefined }) }
}

export function validateConnection(conn: ConnectionConfig): ConnectionErrors {
  const errors: ConnectionErrors = {}
  if (!conn.name.trim()) errors.name = 'Name is required'
  if (!conn.host.trim() && !conn.connectString?.trim()) errors.host = 'Host is required'
  if (!Number.isInteger(conn.port) || conn.port < 1 || conn.port > 65535) errors.port = 'Port must be an integer from 1 to 65535'
  if (conn.driver === 'postgres' && !conn.database?.trim()) errors.database = 'Database is required'
  if (conn.driver === 'oracle' && !conn.database?.trim() && !conn.connectString?.trim()) errors.database = 'Service name is required'
  if (conn.ssh && !conn.ssh.host.trim()) errors.sshHost = 'SSH host is required'
  if (conn.ssh && (!Number.isInteger(conn.ssh.port) || conn.ssh.port < 1 || conn.ssh.port > 65535)) errors.sshPort = 'SSH port must be an integer from 1 to 65535'
  return errors
}
