import assert from 'node:assert/strict'
import { test } from 'node:test'
import { buildExport, buildExportAsync, chunkText, ExportStore } from '../../../src/worker/exports.ts'
import type { ExportClock } from '../../../src/worker/exports.ts'
import type { Column, RawValue } from '../../../src/shared/model.ts'
import type { ExportFormat } from '../../../src/shared/protocol.ts'
import { LIMITS, parseAppError } from '../../../src/shared/protocol.ts'

const quoteIdent = (name: string) => '"' + name.replaceAll('"', '""') + '"'
const cols: Column[] = [
  { name: 'id', type: 'int8' },
  { name: 'name', type: 'varchar(255)' },
  { name: 'other', type: 'text' }
]
const rows: RawValue[][] = [
  ['9007199254740993', 'a,b', null],
  [2, 'line\r\n"quoted"', new Uint8Array([0x01, 0xff])],
  [3, '서울', false]
]

test('CSV uses RFC 4180 header, CRLF, quoting, null as empty and binary hex', () => {
  assert.deepEqual(buildExport(cols, rows, { format: 'csv', quoteIdent }), {
    text: 'id,name,other\r\n9007199254740993,"a,b",\r\n2,"line\r\n""quoted""",01ff\r\n3,서울,false\r\n',
    rows: 3, truncated: false
  })
  assert.equal(buildExport([{ name: 'a,b"', type: 'text' }], [], { format: 'csv', quoteIdent }).text, '"a,b"""\r\n')
})

test('JSON preserves raw JSON primitives, binary hex and exact numeric strings', () => {
  assert.deepEqual(buildExport(cols, rows, { format: 'json', quoteIdent }), {
    text: '[\n  {\n    "id": "9007199254740993",\n    "name": "a,b",\n    "other": null\n  },\n  {\n    "id": 2,\n    "name": "line\\r\\n\\"quoted\\"",\n    "other": "01ff"\n  },\n  {\n    "id": 3,\n    "name": "서울",\n    "other": false\n  }\n]\n',
    rows: 3, truncated: false
  })
})

test('JSON duplicate names receive unique suffixes and preserve user-named columns', () => {
  const columns = ['x', 'x', 'x_2', 'x', '__proto__'].map(name => ({ name, type: 'int' }))
  const result = buildExport(columns, [[1, 2, 3, 4, 5]], { format: 'json', quoteIdent })
  assert.deepEqual(JSON.parse(result.text), [JSON.parse('{"x":1,"x_3":2,"x_2":3,"x_4":4,"__proto__":5}')])
  const repeated = buildExport(['x', 'x', 'x'].map(name => ({ name, type: 'int' })), [[1, 2, 3]], { format: 'json', quoteIdent })
  assert.deepEqual(JSON.parse(repeated.text), [{ x: 1, x_2: 2, x_3: 3 }])
})

test('SQL quotes identifiers, strings, NULLs and binary; numeric strings depend on column type', () => {
  const columns = [
    { name: 'a"b', type: 'NUMBER(38,2)' }, { name: 'txt', type: 'varchar' },
    { name: 'binary', type: 'blob' }, { name: 'bool', type: 'bool' }, { name: 'nullable', type: 'text' }
  ]
  const values: RawValue[][] = [
    ['9007199254740993.25', "O'Reilly", new Uint8Array([0, 255]), true, null],
    ['not numeric', '123', new Uint8Array(), false, '']
  ]
  assert.deepEqual(buildExport(columns, values, { format: 'sql', tableName: 'my"table', quoteIdent }), {
    text: "INSERT INTO \"my\"\"table\" (\"a\"\"b\", \"txt\", \"binary\", \"bool\", \"nullable\") VALUES (9007199254740993.25, 'O''Reilly', X'00ff', TRUE, NULL);\nINSERT INTO \"my\"\"table\" (\"a\"\"b\", \"txt\", \"binary\", \"bool\", \"nullable\") VALUES ('not numeric', '123', X'', FALSE, '');\n",
    rows: 2, truncated: false
  })
  assert.equal(buildExport(cols, [[1, 'a', null]], { format: 'sql', quoteIdent }).text,
    'INSERT INTO "result" ("id", "name", "other") VALUES (1, \'a\', NULL);\n')
})

test('SQL numeric types recognize common database spellings and strict decimal/exponent literals', () => {
  const types = ['int', 'integer', 'int8', 'numeric(30,8)', 'decimal', 'NUMBER', 'float4', 'DOUBLE PRECISION', 'real', 'bigint unsigned', 'smallint']
  const columns = types.map((type, index) => ({ name: String(index), type }))
  const result = buildExport(columns, [types.map(() => '-1.25e+10')], { format: 'sql', quoteIdent })
  assert.ok(result.text.endsWith(`VALUES (${types.map(() => '-1.25e+10').join(', ')});\n`))
  const texts = ['NaN', 'Infinity', '0x10', ' ', '1.2.3', '1+2', '123,456']
  const numeric = texts.map((_, i) => ({ name: String(i), type: 'numeric' }))
  assert.ok(buildExport(numeric, [texts], { format: 'sql', quoteIdent }).text.endsWith("VALUES ('NaN', 'Infinity', '0x10', ' ', '1.2.3', '1+2', '123,456');\n"))
})

test('Markdown escapes pipes and converts all line endings to <br>', () => {
  assert.deepEqual(buildExport([
    { name: 'a|b', type: 'text' }, { name: 'c', type: 'text' }
  ], [['left|right', 'first\r\nsecond\nthird\rfourth'], [null, new Uint8Array([0xab])]], { format: 'markdown', quoteIdent }), {
    text: '| a\\|b | c |\n| --- | --- |\n| left\\|right | first<br>second<br>third<br>fourth |\n|  | ab |\n',
    rows: 2, truncated: false
  })
})

test('maxRows reads at most one lookahead and reports truncation only if more rows exist', () => {
  let pulls = 0
  let closed = false
  function* source(): Iterable<RawValue[]> {
    try {
      for (let i = 0; i < 100; i++) {
        pulls++
        yield [i, 'a', null]
      }
    } finally {
      closed = true
    }
  }
  const result = buildExport(cols, source(), { format: 'csv', quoteIdent, maxRows: 2 })
  assert.deepEqual(result, { text: 'id,name,other\r\n0,a,\r\n1,a,\r\n', rows: 2, truncated: true })
  assert.equal(pulls, 3)
  assert.equal(closed, true)
  assert.equal(buildExport(cols, rows, { format: 'csv', quoteIdent, maxRows: 3 }).truncated, false)
  assert.equal(buildExport(cols, [], { format: 'csv', quoteIdent, maxRows: 0 }).truncated, false)
  assert.equal(buildExport(cols, rows, { format: 'csv', quoteIdent, maxRows: 0 }).truncated, true)
})

for (const format of ['csv', 'json', 'sql', 'markdown'] as const satisfies readonly ExportFormat[]) {
  test(`${format} enforces the UTF-8 limit and keeps complete rows and syntax`, () => {
    const one: RawValue[][] = [[1, '서울😀', 'a']]
    const data = [...one, [2, '서울😀', 'b']]
    const expected = buildExport(cols, one, { format, quoteIdent })
    const maxBytes = Buffer.byteLength(expected.text)
    const limited = buildExport(cols, data, { format, quoteIdent, maxBytes })
    assert.deepEqual(limited, { ...expected, truncated: true })
    assert.equal(Buffer.byteLength(limited.text), maxBytes)
    assert.equal(buildExport(cols, one, { format, quoteIdent, maxBytes }).truncated, false)
    const smaller = buildExport(cols, data, { format, quoteIdent, maxBytes: maxBytes - 1 })
    assert.equal(smaller.rows, 0)
    assert.equal(smaller.truncated, true)
    assert.ok(Buffer.byteLength(smaller.text) <= maxBytes - 1)
    if (format === 'json') assert.deepEqual(JSON.parse(smaller.text), [])
    const impossible = buildExport(cols, data, { format, quoteIdent, maxBytes: 0 })
    assert.equal(impossible.text, '')
    assert.equal(impossible.truncated, true)
  })
}

test('chunkText never splits a surrogate pair or exceeds the UTF-8 budget', () => {
  assert.deepEqual(chunkText('a한😀b€', 4), ['a한', '😀', 'b€'])
  assert.deepEqual(chunkText('abcd', 2), ['ab', 'cd'])
  assert.deepEqual(chunkText('', 4), [])
  const text = '한😀x'.repeat(150_000)
  const chunks = chunkText(text)
  assert.ok(chunks.length > 1)
  assert.ok(chunks.every(chunk => Buffer.byteLength(chunk) <= LIMITS.answerBudgetBytes))
  assert.equal(chunks.join(''), text)
  assert.throws(() => chunkText('😀', 3))
  assert.throws(() => chunkText('abc', 0))
})

test('ExportStore preserves text, byte and chunk counts; drop makes the id stale', () => {
  const store = new ExportStore()
  const text = '서울😀'.repeat(100_000)
  const info = { rows: 100, truncated: false }
  const first = store.put(text, info)
  assert.equal(first.bytes, Buffer.byteLength(text))
  assert.ok(first.chunks > 1)
  assert.throws(() => store.chunk(first.exportId, first.chunks), error => parseAppError(error).code === 'invalid')
  assert.equal(Array.from({ length: first.chunks }, (_, index) => store.chunk(first.exportId, index)).join(''), text)
  assert.throws(() => store.chunk(first.exportId, 0), error => parseAppError(error).code === 'stale')
  const second = store.put('', info)
  assert.notEqual(first.exportId, second.exportId)
  assert.equal(second.bytes, 0)
  assert.equal(second.chunks, 0)
  store.drop(first.exportId)
  store.drop(first.exportId)
  assert.throws(() => store.chunk(first.exportId, 0), error => parseAppError(error).code === 'stale')
})

test('ExportStore keeps JSON-encoded chunk responses within the bridge answer budget', () => {
  const text = '"\\\n\u0000한😀'.repeat(100_000)
  const store = new ExportStore()
  const info = store.put(text, { rows: 1, truncated: false })
  assert.throws(() => store.chunk(info.exportId, NaN), error => parseAppError(error).code === 'invalid')
  const chunks = Array.from({ length: info.chunks }, (_, index) => store.chunk(info.exportId, index))
  assert.equal(chunks.join(''), text)
  assert.ok(chunks.every(data => Buffer.byteLength(JSON.stringify({ data })) <= LIMITS.answerBudgetBytes))
  assert.throws(() => store.chunk(info.exportId, 0), error => parseAppError(error).code === 'stale')
})

class FakeExportClock implements ExportClock {
  private now = 0
  private nextId = 1
  private readonly tasks = new Map<number, { due: number; callback: () => void }>()

  setTimeout(callback: () => void, delayMs: number): number {
    const id = this.nextId++
    this.tasks.set(id, { due: this.now + delayMs, callback })
    return id
  }

  clearTimeout(handle: unknown): void {
    this.tasks.delete(handle as number)
  }

  advance(milliseconds: number): void {
    const target = this.now + milliseconds
    while (true) {
      const next = [...this.tasks.entries()].sort((a, b) => a[1].due - b[1].due)[0]
      if (!next || next[1].due > target) break
      this.now = next[1].due
      this.tasks.delete(next[0])
      next[1].callback()
    }
    this.now = target
  }
}

test('ExportStore drops the oldest export at capacity and expires exports after ten minutes', () => {
  const store = new ExportStore()
  const a = store.put('a', { rows: 1, truncated: false })
  const b = store.put('b', { rows: 1, truncated: false })
  const c = store.put('c', { rows: 1, truncated: false })
  const d = store.put('d', { rows: 1, truncated: false })
  assert.throws(() => store.chunk(a.exportId, 0), error => parseAppError(error).code === 'stale')
  assert.equal(store.chunk(b.exportId, 0), 'b')
  assert.equal(store.chunk(c.exportId, 0), 'c')
  assert.equal(store.chunk(d.exportId, 0), 'd')

  const clock = new FakeExportClock()
  const timedStore = new ExportStore({ clock })
  const expiring = timedStore.put('x'.repeat(LIMITS.answerBudgetBytes + 1), { rows: 1, truncated: false })
  clock.advance(599_999)
  assert.doesNotThrow(() => timedStore.chunk(expiring.exportId, 0))
  clock.advance(1)
  assert.throws(() => timedStore.chunk(expiring.exportId, 0), error => parseAppError(error).code === 'stale')
})

test('an oversized first value truncates without emitting a partial row', () => {
  const columns = [{ name: 'payload', type: 'blob' }]
  const data = [[new Uint8Array(1024 * 1024)]]
  for (const format of ['csv', 'json', 'sql', 'markdown'] as const) {
    const expected = buildExport(columns, [], { format, quoteIdent })
    assert.deepEqual(buildExport(columns, data, { format, quoteIdent, maxBytes: 1024 }), {
      ...expected, truncated: true
    })
  }
})

test('async exports stop consuming a lazy source as soon as the row limit is reached', async () => {
  let yielded = 0
  let closed = false
  async function* source(): AsyncGenerator<RawValue[]> {
    try {
      for (let index = 0; index < 100_000; index++) {
        yielded++
        yield [index]
      }
    } finally {
      closed = true
    }
  }

  const result = await buildExportAsync([{ name: 'id', type: 'int' }], source(), {
    format: 'csv', quoteIdent, maxRows: 1, maxBytes: 100
  })

  assert.equal(result.rows, 1)
  assert.equal(result.truncated, true)
  assert.equal(yielded, 2)
  assert.equal(closed, true)
})
