import assert from 'node:assert/strict'
import { test } from 'node:test'
import { emptyDoc, mergeOrcadb, newConnectionId, parseOrcadb, serializeOrcadb, unsupportedConnections } from '../../../src/shared/orcadb.ts'
import type { OrcadbDoc } from '../../../src/shared/orcadb.ts'
import type { ConnectionConfig } from '../../../src/shared/model.ts'

const conn = (id: string, name = id): ConnectionConfig => ({
  id, name, driver: 'postgres', host: 'localhost', port: 5432
})
const sqliteConn: ConnectionConfig = { id: 'c-sqlite', name: 'Local SQLite', driver: 'sqlite', file: './data/app.sqlite' }
const doc = (...connections: ConnectionConfig[]): OrcadbDoc => ({ format: 1, connections })

test('empty and whitespace input creates an independent empty document', () => {
  for (const input of ['', '  ', '\n\t']) assert.deepEqual(parseOrcadb(input), { ok: true, doc: doc() })
  const first = emptyDoc()
  first.connections.push(conn('a'))
  assert.deepEqual(emptyDoc(), doc())
})

test('SQLite connections need only a shared database file path', () => {
  const parsed = parseOrcadb(JSON.stringify({ format: 1, connections: [sqliteConn] }))
  assert.deepEqual(parsed, { ok: true, doc: { format: 1, connections: [sqliteConn] } })
  assert.equal(serializeOrcadb({ format: 1, connections: [sqliteConn] }), '{\n  "format": 1,\n  "connections": [\n    {\n      "id": "c-sqlite",\n      "name": "Local SQLite",\n      "driver": "sqlite",\n      "file": "./data/app.sqlite"\n    }\n  ]\n}\n')
  assert.deepEqual(parseOrcadb(JSON.stringify({ format: 1, connections: [{ ...sqliteConn, file: ':memory:' }] })).ok, true)
})

test('round-trip preserves unknown keys and normalizes key order without mutating the document', () => {
  const input = {
    versionLabel: 'experimental',
    connections: [{
      extraZ: { more: [true, null, 3] }, schemas: ['public'], ssh: { port: 22, host: 'jump' },
      tls: { x: 'future', mode: 'require' }, readOnly: true, color: 'red',
      connectString: 'service', oracle: { future: true, sid: true }, database: 'db',
      port: 1521, host: 'db', driver: 'oracle', name: 'Oracle', id: 'c-12345678', extraA: 1
    }],
    format: 1,
    other: 2
  }
  const parsed = parseOrcadb(JSON.stringify(input))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.doc, input)
  const serialized = serializeOrcadb(parsed.doc)
  const ordered = {
    format: 1,
    connections: [{
      id: 'c-12345678', name: 'Oracle', driver: 'oracle', host: 'db', port: 1521,
      database: 'db', oracle: { sid: true, future: true }, connectString: 'service', color: 'red',
      readOnly: true, tls: { mode: 'require', x: 'future' }, ssh: { host: 'jump', port: 22 },
      schemas: ['public'], extraZ: { more: [true, null, 3] }, extraA: 1
    }],
    versionLabel: 'experimental', other: 2
  }
  assert.equal(serialized, JSON.stringify(ordered, null, 2) + '\n')
  assert.deepEqual(parseOrcadb(serialized), parsed)
  assert.equal(JSON.stringify(parsed.doc), JSON.stringify(input))
  assert.equal(serializeOrcadb(emptyDoc()), '{\n  "format": 1,\n  "connections": []\n}\n')
})

test('serialization strips credential-like keys from connections, ssh and tls but keeps other unknown keys', () => {
  const input = JSON.stringify({
    format: 1,
    connections: [{
      id: 'c-credentials', name: 'db', driver: 'postgres', host: 'localhost', port: 5432,
      Password: 'root-secret', PASSWD: 'root-passwd', pwd: 'root-pwd', passphrase: 'root-passphrase',
      Secret: 'root-secret-value', token: 'root-token', privateKey: 'root-private-key', futureConnection: true,
      tls: { mode: 'verify-full', PaSsWoRd: 'tls-secret', futureTls: 'kept' },
      ssh: { host: 'jump', port: 22, Passphrase: 'ssh-passphrase', Token: 'ssh-token', futureSsh: 'kept' },
      oracle: { token: 'not-in-ssh-or-tls', futureOracle: true }
    }]
  })
  const parsed = parseOrcadb(input)
  assert.ok(parsed.ok)
  if (!parsed.ok) return
  assert.equal(parsed.doc.connections[0]?.Password, 'root-secret')

  const saved = JSON.parse(serializeOrcadb(parsed.doc)) as { connections: Record<string, unknown>[] }
  const connection = saved.connections[0]!
  assert.deepEqual(connection, {
    id: 'c-credentials', name: 'db', driver: 'postgres', host: 'localhost', port: 5432,
    tls: { mode: 'verify-full', futureTls: 'kept' },
    ssh: { host: 'jump', port: 22, futureSsh: 'kept' },
    oracle: { token: 'not-in-ssh-or-tls', futureOracle: true },
    futureConnection: true
  })
  assert.deepEqual(parseOrcadb(JSON.stringify(saved)), { ok: true, doc: saved })
})

test('MongoDB URIs keep credentials out of parsed and serialized workspace settings', () => {
  const input = JSON.stringify({
    format: 1,
    connections: [{
      id: 'mongo-safe', name: 'MongoDB', driver: 'mongodb', host: 'cluster.example', port: 27017,
      mongodb: { connectionString: 'mongodb+srv://ada:p%40ss@cluster.example/app?retryWrites=true', authSource: 'admin' }
    }, {
      id: 'redis-safe', name: 'Redis', driver: 'redis', host: 'localhost', port: 6379, redis: { databaseIndex: 3 }
    }]
  })
  const parsed = parseOrcadb(input)
  assert.ok(parsed.ok)
  if (!parsed.ok) return
  assert.equal(parsed.doc.connections[0]?.mongodb?.connectionString, 'mongodb+srv://cluster.example/app?retryWrites=true')
  const serialized = serializeOrcadb(parsed.doc)
  assert.doesNotMatch(serialized, /ada|p%40ss/)
  assert.match(serialized, /"databaseIndex": 3/)
  assert.equal(parseOrcadb(serialized).ok, true)
})

const invalid: [string, RegExp][] = [
  ['{', /JSON/i], ['null', /object/i], ['[]', /object/i],
  ['{}', /format.*1/], ['{"format":2,"connections":[]}', /format.*1/],
  ['{"format":1,"connections":{}}', /connections.*array/],
  [JSON.stringify(doc(conn('a'), null as never)), /connections\[1\].*object/],
  ...([
    ['id', 4, /connections\[2\]\.id.*string/],
    ['name', null, /connections\[2\]\.name.*string/],
    ['driver', 1, /connections\[2\]\.driver must be a string/],
    ['host', false, /connections\[2\]\.host.*string/],
    ['port', '5432', /connections\[2\]\.port must be an integer/],
    ['port', 12.5, /connections\[2\]\.port must be an integer/],
    ['port', undefined, /connections\[2\]\.port must be an integer/]
  ] as const).map(([key, value, error]): [string, RegExp] =>
    [JSON.stringify(doc(conn('a'), conn('b'), { ...conn('c'), [key]: value })), error])
]
for (const [input, message] of invalid) {
  test(`invalid input: ${input}`, () => {
    const result = parseOrcadb(input)
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.error, message)
  })
}

test('SQLite paths are required and existing server documents still require host and port', () => {
  for (const connection of [{ ...sqliteConn, file: undefined }, { ...sqliteConn, file: '' }]) {
    const result = parseOrcadb(JSON.stringify({ format: 1, connections: [connection] }))
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.error, /connections\[0\]\.file/)
  }
  for (const connection of [{ ...conn('missing-host'), host: undefined }, { ...conn('missing-port'), port: undefined }]) {
    const result = parseOrcadb(JSON.stringify({ format: 1, connections: [connection] }))
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.error, /connections\[0\]\.(host|port)/)
  }
})

const a = conn('a')
const b = conn('b')
const mineA = conn('a', 'mine')
const outsideA = conn('a', 'outside')
const mergeCases: [string, OrcadbDoc, OrcadbDoc, OrcadbDoc, OrcadbDoc][] = [
  ['untouched', doc(a), doc(a), doc(a), doc(a)],
  ['mine edited', doc(a), doc(a), doc(mineA), doc(mineA)],
  ['outside edited', doc(a), doc(outsideA), doc(a), doc(outsideA)],
  ['both edited', doc(a), doc(outsideA), doc(mineA), doc(mineA)],
  ['mine deleted, outside unchanged', doc(a), doc(a), doc(), doc()],
  ['outside deleted, mine unchanged', doc(a), doc(), doc(a), doc()],
  ['mine deleted, outside edited', doc(a), doc(outsideA), doc(), doc(outsideA)],
  ['outside deleted, mine edited', doc(a), doc(), doc(mineA), doc(mineA)],
  ['both deleted', doc(a), doc(), doc(), doc()],
  ['both added same id', doc(), doc(outsideA), doc(mineA), doc(mineA)],
  ['independent additions preserve mine order then outside order', doc(a), doc(conn('c'), a, conn('d')), doc(b, a), doc(b, a, conn('c'), conn('d'))],
  ['independent edits merge', doc(a, b), doc(outsideA, b), doc(a, conn('b', 'mine')), doc(outsideA, conn('b', 'mine'))],
  ['outside restoration and addition follow mine order', doc(a, b), doc(outsideA, b, conn('c')), doc(b), doc(b, outsideA, conn('c'))],
  ['key order differences are not edits', doc({ ...a, future: { x: 1, y: [2] } }), doc(outsideA),
    doc({ ...a, future: { y: [2], x: 1 } }), doc(outsideA)]
]
for (const [name, base, outside, mine, expected] of mergeCases) {
  test(`merge: ${name}`, () => {
    const before = JSON.stringify([base, outside, mine])
    assert.deepEqual(mergeOrcadb(base, outside, mine), expected)
    assert.equal(JSON.stringify([base, outside, mine]), before)
  })
}

test('top-level unknown keys merge independently with mine winning conflicts including deletion', () => {
  const base = { ...doc(a), mineEdit: 1, outsideEdit: 1, conflict: 1, outsideDelete: 1, mineDelete: 1 }
  const outside = { ...doc(a), mineEdit: 1, outsideEdit: 2, conflict: 2, mineDelete: 2, outsideNew: 'outside' }
  const mine = { ...doc(a), mineEdit: 2, outsideEdit: 1, conflict: 3, outsideDelete: 1, mineNew: 'mine' }
  const merged = mergeOrcadb(base, outside, mine)
  assert.deepEqual(merged, { ...doc(a), mineEdit: 2, outsideEdit: 2, conflict: 3, mineNew: 'mine', outsideNew: 'outside' })
  assert.deepEqual(Object.keys(merged), ['format', 'connections', 'mineEdit', 'outsideEdit', 'conflict', 'mineNew', 'outsideNew'])
})

test('unknown own keys such as __proto__ round-trip as data', () => {
  const parsed = parseOrcadb('{"format":1,"connections":[],"__proto__":{"future":true}}')
  assert.ok(parsed.ok)
  const merged = mergeOrcadb(doc(), doc(), parsed.doc)
  assert.equal(Object.hasOwn(merged, '__proto__'), true)
  assert.deepEqual(JSON.parse(serializeOrcadb(merged)), parsed.doc)
})

test('new ids have eight lowercase hex digits and never collide with taken ids', () => {
  const ids = new Set<string>()
  assert.match(newConnectionId(), /^c-[0-9a-f]{8}$/)
  for (let i = 0; i < 100; i++) {
    const id = newConnectionId(ids.values())
    assert.match(id, /^c-[0-9a-f]{8}$/)
    assert.ok(!ids.has(id))
    ids.add(id)
  }
})

test('connections with a driver this version does not know are set aside and saved back unchanged', () => {
  const future = { id: 'c-future', name: 'Cache', driver: 'cassandra', hosts: ['a', 'b'], keyspace: 'app' }
  const text = JSON.stringify({ format: 1, connections: [conn('a'), future, sqliteConn] })
  const parsed = parseOrcadb(text)
  assert.equal(parsed.ok, true)
  if (!parsed.ok) return
  assert.deepEqual(parsed.doc.connections.map(item => item.id), ['a', 'c-sqlite'])
  assert.deepEqual(unsupportedConnections(parsed.doc), [future])
  const saved = JSON.parse(serializeOrcadb(parsed.doc))
  assert.deepEqual(saved.connections.map((item: { id: string }) => item.id), ['a', 'c-sqlite', 'c-future'])
  assert.deepEqual(saved.connections[2], future)
  assert.equal(Object.keys(saved).some(key => key.startsWith('__')), false)
})

test('an unknown driver entry still needs a string id and name', () => {
  const result = parseOrcadb(JSON.stringify({ format: 1, connections: [{ id: 'x', driver: 'cassandra' }] }))
  assert.equal(result.ok, false)
})
