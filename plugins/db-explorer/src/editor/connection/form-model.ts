import { DEFAULT_PORTS, type ConnectionConfig, type DriverId } from '../../shared/model.ts'

export type ConnectionErrors = Partial<Record<'name' | 'host' | 'port' | 'database' | 'connectionString' | 'sshHost' | 'sshPort', string>>

export function changeDriver(conn: ConnectionConfig, driver: DriverId): ConnectionConfig {
  if (driver === 'sqlite') {
    const changed: ConnectionConfig = { ...conn, driver, file: conn.file ?? '' }
    delete changed.host
    delete changed.port
    delete changed.database
    delete changed.connectString
    delete changed.oracle
    delete changed.tls
    delete changed.ssh
    return changed
  }
  const previousPort = DEFAULT_PORTS[conn.driver]
  const nextPort = DEFAULT_PORTS[driver]!
  const changed: ConnectionConfig = { ...conn, driver, host: conn.host ?? 'localhost', port: conn.port ?? nextPort }
  delete changed.file
  if (previousPort !== undefined && conn.port === previousPort) changed.port = nextPort
  const defaultDatabase: Partial<Record<DriverId, string>> = {
    postgres: 'postgres', sqlserver: 'master', clickhouse: 'default'
  }
  const currentDefault = defaultDatabase[conn.driver]
  if (currentDefault !== undefined && conn.database === currentDefault) changed.database = defaultDatabase[driver]
  else if (!changed.database && defaultDatabase[driver] !== undefined) changed.database = defaultDatabase[driver]
  if (driver === 'oracle' && !changed.database) changed.database = undefined
  return changed
}

export function validateConnection(conn: ConnectionConfig): ConnectionErrors {
  const errors: ConnectionErrors = {}
  if (!conn.name.trim()) errors.name = 'Name is required'
  if (conn.driver === 'sqlite') {
    if (!conn.file?.trim()) errors.database = 'Database file is required'
  } else {
    if (!conn.host?.trim() && !conn.connectString?.trim() && !conn.mongodb?.connectionString?.trim()) errors.host = 'Host is required'
    if (!Number.isInteger(conn.port) || conn.port! < 1 || conn.port! > 65535) errors.port = 'Port must be an integer from 1 to 65535'
    if (conn.driver === 'postgres' && !conn.database?.trim()) errors.database = 'Database is required'
    if (conn.driver === 'oracle' && !conn.database?.trim() && !conn.connectString?.trim()) errors.database = 'Service name is required'
    if (conn.driver === 'redis' && (!Number.isInteger(conn.redis?.databaseIndex ?? 0) || (conn.redis?.databaseIndex ?? 0) < 0 || (conn.redis?.databaseIndex ?? 0) > 15)) errors.database = 'Database index must be from 0 to 15'
    if (conn.driver === 'mongodb' && conn.mongodb?.connectionString?.trim()) {
      if (!/^mongodb(?:\+srv)?:\/\//i.test(conn.mongodb.connectionString)) errors.connectionString = 'Use mongodb:// or mongodb+srv://'
      if (conn.ssh) errors.connectionString = 'Use host and port to connect through an SSH tunnel'
    }
    if (conn.ssh && !conn.ssh.host.trim()) errors.sshHost = 'SSH host is required'
    if (conn.ssh && (!Number.isInteger(conn.ssh.port) || conn.ssh.port < 1 || conn.ssh.port > 65535)) errors.sshPort = 'SSH port must be an integer from 1 to 65535'
  }
  return errors
}
