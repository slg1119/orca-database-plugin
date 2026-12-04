import type { ConnectionConfig } from './model.ts'
import { sanitizeMongoUri } from './nosql/mongodb-uri.ts'

export type OrcadbDoc = { format: 1; connections: ConnectionConfig[]; [extra: string]: unknown }
export type ParseResult = { ok: true; doc: OrcadbDoc } | { ok: false; error: string }

const connectionKeys = ['id', 'name', 'driver', 'file', 'host', 'port', 'database', 'oracle', 'connectString',
  'color', 'readOnly', 'tls', 'ssh', 'schemas', 'redis', 'mongodb']
const docKeys = ['format', 'connections']
const credentialKeys = new Set(['password', 'passwd', 'pwd', 'passphrase', 'secret', 'token', 'privatekey'])

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

const KNOWN_DRIVERS = new Set(['postgres', 'mysql', 'oracle', 'sqlite', 'sqlserver', 'clickhouse', 'redis', 'mongodb'])
/** Where connections for drivers this version does not know wait until the document is saved. */
const UNSUPPORTED_KEY = '__unsupportedConnections'

/** Connections in the file whose driver needs a newer DB Explorer. They are kept as written. */
export function unsupportedConnections(doc: OrcadbDoc): Record<string, unknown>[] {
  const value = doc[UNSUPPORTED_KEY]
  return Array.isArray(value) ? value as Record<string, unknown>[] : []
}

export function emptyDoc(): OrcadbDoc {
  return { format: 1, connections: [] }
}

export function parseOrcadb(text: string): ParseResult {
  if (!text.trim()) return { ok: true, doc: emptyDoc() }
  const fail = (error: string): ParseResult => ({ ok: false, error })
  let value: unknown
  try {
    value = JSON.parse(text)
  } catch (error) {
    return fail(`Invalid JSON: ${error instanceof Error ? error.message : String(error)}`)
  }

  if (!isObject(value)) return fail('Document must be an object')
  if (value.format !== 1) return fail('format must be 1')
  if (!Array.isArray(value.connections)) return fail('connections must be an array')
  const known: unknown[] = []
  const unsupported: Record<string, unknown>[] = []
  for (const [index, connection] of value.connections.entries()) {
    const path = `connections[${index}]`
    if (!isObject(connection)) return fail(`${path} must be an object`)
    for (const key of ['id', 'name']) {
      if (typeof connection[key] !== 'string') return fail(`${path}.${key} must be a string`)
    }
    if (typeof connection.driver !== 'string') return fail(`${path}.driver must be a string`)
    // A newer DB Explorer may add drivers: keep those connections instead of rejecting the file.
    if (!KNOWN_DRIVERS.has(connection.driver)) {
      unsupported.push(connection)
      continue
    }
    known.push(connection)
    if (connection.driver === 'sqlite') {
      if (typeof connection.file !== 'string' || !connection.file.trim()) return fail(`${path}.file must be a non-empty string`)
    } else {
      if (typeof connection.host !== 'string') return fail(`${path}.host must be a string`)
      if (!Number.isInteger(connection.port)) return fail(`${path}.port must be an integer`)
    }
    if (connection.driver === 'mongodb' && isObject(connection.mongodb) && typeof connection.mongodb.connectionString === 'string') {
      try {
        connection.mongodb.connectionString = sanitizeMongoUri(connection.mongodb.connectionString).connectionString
      } catch (error) {
        return fail(`${path}.mongodb.connectionString is invalid: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
  const doc = { ...value, connections: known } as OrcadbDoc
  delete doc[UNSUPPORTED_KEY]
  if (unsupported.length) doc[UNSUPPORTED_KEY] = unsupported
  return { ok: true, doc }
}

function orderKeys(value: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  return Object.fromEntries([
    ...keys.filter(key => Object.hasOwn(value, key)).map(key => [key, value[key]]),
    ...Object.entries(value).filter(([key]) => !keys.includes(key))
  ])
}

function withoutCredentialKeys(value: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(value).filter(([key]) => !credentialKeys.has(key.toLowerCase())))
}

export function serializeOrcadb(doc: OrcadbDoc): string {
  const connections = doc.connections.map(connection => {
    const ordered = orderKeys(withoutCredentialKeys(connection), connectionKeys)
    for (const [key, keys] of [['oracle', ['sid']], ['tls', ['mode']], ['ssh', ['host', 'port']], ['redis', ['databaseIndex']], ['mongodb', ['connectionString', 'authSource']]] as const) {
      const nested = ordered[key]
      if (isObject(nested)) {
        let safe = key === 'tls' || key === 'ssh' || key === 'mongodb' ? withoutCredentialKeys(nested) : nested
        if (key === 'mongodb' && typeof safe.connectionString === 'string') {
          safe = { ...safe, connectionString: sanitizeMongoUri(safe.connectionString).connectionString }
        }
        ordered[key] = orderKeys(safe, keys)
      }
    }
    return ordered
  })
  const { [UNSUPPORTED_KEY]: _unsupported, ...rest } = doc
  return JSON.stringify(orderKeys({ ...rest, connections: [...connections, ...unsupportedConnections(doc)] }, docKeys), null, 2) + '\n'
}

/** JSON objects may have reordered keys without any semantic change. */
function equal(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((value, index) => equal(value, b[index]))
  }
  if (isObject(a) && isObject(b)) {
    const keys = Object.keys(a)
    return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && equal(a[key], b[key]))
  }
  return false
}

function mergeConnection(base: ConnectionConfig | undefined, outside: ConnectionConfig | undefined,
  mine: ConnectionConfig | undefined): ConnectionConfig | undefined {
  if (equal(mine, base)) return outside
  if (equal(outside, base)) return mine
  return mine ?? outside
}

export function mergeOrcadb(base: OrcadbDoc, outside: OrcadbDoc, mine: OrcadbDoc): OrcadbDoc {
  const byId = (doc: OrcadbDoc) => new Map(doc.connections.map(connection => [connection.id, connection]))
  const baseById = byId(base)
  const outsideById = byId(outside)
  const mineById = byId(mine)
  const ids = new Set([...mineById.keys(), ...outsideById.keys()])
  const connections: ConnectionConfig[] = []
  for (const id of ids) {
    const connection = mergeConnection(baseById.get(id), outsideById.get(id), mineById.get(id))
    if (connection) connections.push(connection)
  }

  const extras: [string, unknown][] = []
  const keys = new Set([...Object.keys(mine), ...Object.keys(outside)])
  const own = (doc: OrcadbDoc, key: string) => Object.hasOwn(doc, key) ? doc[key] : undefined
  for (const key of keys) {
    if (docKeys.includes(key)) continue
    const source = equal(own(mine, key), own(base, key)) ? outside : mine
    if (Object.hasOwn(source, key)) extras.push([key, source[key]])
  }
  return { format: 1, connections, ...Object.fromEntries(extras) }
}

export function newConnectionId(taken?: Iterable<string>): string {
  const ids = new Set(taken)
  let id: string
  do {
    const bytes = crypto.getRandomValues(new Uint8Array(4))
    id = 'c-' + Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('')
  } while (ids.has(id))
  return id
}
