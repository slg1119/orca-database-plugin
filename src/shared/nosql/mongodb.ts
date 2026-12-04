type JsonRecord = Record<string, unknown>

export type MongoStatement =
  | { kind: 'show-collections' }
  | { kind: 'find' | 'findOne'; collection: string; filter: JsonRecord; sort?: JsonRecord; projection?: JsonRecord; limit?: number }
  | { kind: 'aggregate'; collection: string; pipeline: unknown[] }
  | { kind: 'countDocuments'; collection: string; filter: JsonRecord }
  | { kind: 'distinct'; collection: string; field: string; filter: JsonRecord }
  | { kind: 'insertOne'; collection: string; document: JsonRecord }
  | { kind: 'updateMany'; collection: string; filter: JsonRecord; update: JsonRecord }
  | { kind: 'deleteMany'; collection: string; filter: JsonRecord }
  | { kind: 'drop'; collection: string }
  | { kind: 'runCommand'; command: JsonRecord }

function invalid(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid' })
}

function splitArguments(source: string): string[] {
  const values: string[] = []
  let start = 0
  let depth = 0
  let quote = ''
  let escaped = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]!
    if (escaped) { escaped = false; continue }
    if (quote) {
      if (char === '\\') escaped = true
      else if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") { quote = char; continue }
    if (char === '{' || char === '[' || char === '(') depth += 1
    else if (char === '}' || char === ']' || char === ')') depth -= 1
    else if (char === ',' && depth === 0) {
      values.push(source.slice(start, index).trim())
      start = index + 1
    }
    if (depth < 0) throw invalid('Mongo statement has unbalanced delimiters')
  }
  if (quote || depth !== 0) throw invalid('Mongo statement has unbalanced quotes or delimiters')
  const last = source.slice(start).trim()
  if (last) values.push(last)
  return values
}

function readCall(source: string, offset: number): { args: string[]; end: number } {
  if (source[offset] !== '(') throw invalid('Expected a method call')
  let depth = 0
  let quote = ''
  let escaped = false
  for (let index = offset; index < source.length; index += 1) {
    const char = source[index]!
    if (escaped) { escaped = false; continue }
    if (quote) {
      if (char === '\\') escaped = true
      else if (char === quote) quote = ''
      continue
    }
    if (char === '"' || char === "'") { quote = char; continue }
    if (char === '(') depth += 1
    else if (char === ')') {
      depth -= 1
      if (depth === 0) return { args: splitArguments(source.slice(offset + 1, index)), end: index + 1 }
    }
  }
  throw invalid('Mongo statement contains an unclosed method call')
}

const shellHelpers: Record<string, string> = { ObjectId: '$oid', ISODate: '$date', Date: '$date' }

/**
 * Rewrites the mongosh spellings people type into EJSON text: bare keys (`{ total: 1 }`),
 * single-quoted strings, and `ObjectId("…")` / `ISODate("…")` / `new Date("…")`.
 * It only moves quotes; nothing is evaluated, and anything else is left for EJSON to reject.
 */
export function shellToEjson(source: string): string {
  let out = ''
  let index = 0
  const at = (offset: number) => source[offset] ?? ''
  const skipSpace = (from: number) => { let i = from; while (/\s/.test(at(i))) i += 1; return i }
  const readString = (from: number): [string, number] => {
    const quote = at(from)
    let value = ''
    let i = from + 1
    while (i < source.length && at(i) !== quote) {
      if (at(i) === '\\' && i + 1 < source.length) {
        const next = at(i + 1)
        value += next === quote || next === "'" ? next : at(i) + next
        i += 2
      } else { value += at(i); i += 1 }
    }
    return [value, i + 1]
  }
  const jsonString = (value: string) => '"' + value.replaceAll('\\"', '\u0000').replaceAll('"', '\\"').replaceAll('\u0000', '\\"') + '"'
  while (index < source.length) {
    const char = at(index)
    if (char === '"' || char === "'") {
      const [value, end] = readString(index)
      out += char === '"' ? source.slice(index, end) : jsonString(value)
      index = end
      continue
    }
    const word = /^[A-Za-z_$][\w$]*/.exec(source.slice(index))?.[0]
    if (word && !/[\w$.]/.test(at(index - 1))) {
      let after = skipSpace(index + word.length)
      let helper = word
      if (word === 'new') {
        const next = skipSpace(after)
        const name = /^[A-Za-z_$][\w$]*/.exec(source.slice(next))?.[0]
        if (name === 'Date') { helper = name; after = skipSpace(next + name.length) }
      }
      if (at(after) === ':') { out += jsonString(word); index = index + word.length; continue }
      const key = shellHelpers[helper]
      if (key && at(after) === '(') {
        const open = skipSpace(after + 1)
        if (at(open) === '"' || at(open) === "'") {
          const [value, end] = readString(open)
          const close = skipSpace(end)
          if (at(close) === ')') { out += `{"${key}":${jsonString(value)}}`; index = close + 1; continue }
        }
      }
      out += word
      index += word.length
      continue
    }
    out += char
    index += 1
  }
  return out
}

export async function parseMongoEjson(source: string, label = 'Mongo argument'): Promise<unknown> {
  let value: unknown
  try {
    const { EJSON, Double, Int32 } = await import('bson')
    value = normalizeEjsonNumbers(EJSON.parse(shellToEjson(source), { relaxed: false }), Int32, Double)
  } catch {
    throw invalid(`${label} must be valid relaxed EJSON`)
  }
  assertNoServerJavaScript(value)
  return value
}

function normalizeEjsonNumbers(value: unknown, Int32: typeof import('bson').Int32, Double: typeof import('bson').Double): unknown {
  if (value instanceof Int32 || value instanceof Double) return value.valueOf()
  if (Array.isArray(value)) return value.map(item => normalizeEjsonNumbers(item, Int32, Double))
  if (typeof value === 'object' && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, normalizeEjsonNumbers(item, Int32, Double)]))
  }
  return value
}

function assertNoServerJavaScript(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) assertNoServerJavaScript(item)
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, item] of Object.entries(value)) {
      if (key === '$where' || key === '$function' || key === '$accumulator') {
        throw invalid('Server-side JavaScript expressions are not supported')
      }
      assertNoServerJavaScript(item)
    }
  }
}

function record(value: unknown, label: string): JsonRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) throw invalid(`${label} must be an object`)
  return value as JsonRecord
}

async function objectArgument(args: string[], index: number, label: string, fallback: JsonRecord = {}): Promise<JsonRecord> {
  const source = args[index]
  if (!source) return fallback
  return record(await parseMongoEjson(source, label), label)
}

async function arrayArgument(args: string[], index: number, label: string): Promise<unknown[]> {
  const source = args[index]
  if (!source) throw invalid(`${label} is required`)
  const value = await parseMongoEjson(source, label)
  if (!Array.isArray(value)) throw invalid(`${label} must be an array`)
  return value
}

const readCommands = new Set([
  'ping', 'buildinfo', 'serverstatus', 'dbstats', 'collstats', 'listdatabases', 'listcollections', 'connectionstatus',
  'find', 'count', 'distinct', 'hello', 'ismaster'
])

export function mongoCommandIsReadOnly(statement: MongoStatement): boolean {
  if (statement.kind === 'insertOne' || statement.kind === 'updateMany' || statement.kind === 'deleteMany' || statement.kind === 'drop') return false
  if (statement.kind === 'aggregate') return !statement.pipeline.some(stage =>
    typeof stage === 'object' && stage !== null && ('$out' in stage || '$merge' in stage)
  )
  if (statement.kind === 'runCommand') {
    const name = Object.keys(statement.command)[0]?.toLowerCase() ?? ''
    if (name === 'aggregate') {
      const pipeline = statement.command.pipeline
      return !Array.isArray(pipeline) || !pipeline.some(stage =>
        typeof stage === 'object' && stage !== null && ('$out' in stage || '$merge' in stage)
      )
    }
    return readCommands.has(name)
  }
  return true
}

export function mongoStatementRequiresConfirmation(statement: MongoStatement): boolean {
  return !mongoCommandIsReadOnly(statement)
}

/** Parses a limited Mongo shell grammar. No JavaScript expressions are evaluated. */
export async function parseMongoStatement(input: string): Promise<MongoStatement> {
  const source = input.trim().replace(/;\s*$/, '')
  if (/^show\s+collections$/i.test(source)) return { kind: 'show-collections' }
  if (!source) throw invalid('Enter one Mongo statement')

  const commandMatch = /^db\.runCommand\s*/.exec(source)
  if (commandMatch) {
    const call = readCall(source, commandMatch[0].length)
    if (source.slice(call.end).trim()) throw invalid('Only one Mongo statement can run at a time')
    return { kind: 'runCommand', command: record(await parseMongoEjson(call.args[0] ?? '', 'Command'), 'Command') }
  }

  const methodMatch = /^db\.([A-Za-z_][\w$]*)\.(findOne|find|aggregate|countDocuments|distinct|insertOne|updateMany|deleteMany|drop)\s*/.exec(source)
  if (!methodMatch) throw invalid('Supported statements: find, findOne, aggregate, countDocuments, distinct, db.runCommand, and show collections')
  const collection = methodMatch[1]!
  let kind = methodMatch[2]!
  const initial = readCall(source, methodMatch[0].length)
  let rest = source.slice(initial.end).trim()
  const args = initial.args
  let sort: JsonRecord | undefined
  let projection: JsonRecord | undefined
  let limit: number | undefined

  if (rest && kind !== 'find' && kind !== 'findOne') throw invalid('Cursor methods can only follow find or findOne')
  while (rest) {
    const next = /^\.(sort|project|limit)\s*/.exec(rest)
    if (!next) throw invalid('Unsupported Mongo cursor method')
    const call = readCall(rest, next[0].length)
    if (next[1] === 'sort') sort = await objectArgument(call.args, 0, 'Sort')
    else if (next[1] === 'project') projection = await objectArgument(call.args, 0, 'Projection')
    else {
      const parsed = Number(call.args[0])
      if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > 100_000) throw invalid('Limit must be an integer from 0 to 100000')
      limit = parsed
    }
    rest = rest.slice(call.end).trim()
  }

  if (kind === 'find' || kind === 'findOne') {
    if (args.length > (kind === 'find' ? 2 : 1)) throw invalid(`${kind} accepts ${kind === 'find' ? 'a filter and optional projection' : 'one filter'}`)
    const selectedProjection = projection ?? (kind === 'find' && args[1] ? await objectArgument(args, 1, 'Projection') : undefined)
    return { kind, collection, filter: await objectArgument(args, 0, 'Filter'), ...(sort ? { sort } : {}), ...(selectedProjection ? { projection: selectedProjection } : {}), ...(limit !== undefined ? { limit } : {}) }
  }
  if (kind === 'aggregate') {
    if (args.length !== 1) throw invalid('aggregate accepts one pipeline')
    return { kind, collection, pipeline: await arrayArgument(args, 0, 'Pipeline') }
  }
  if (kind === 'countDocuments') {
    if (args.length > 1) throw invalid('countDocuments accepts one filter')
    return { kind, collection, filter: await objectArgument(args, 0, 'Filter') }
  }
  if (kind === 'distinct') {
    if (args.length < 1 || args.length > 2) throw invalid('distinct accepts a field and optional filter')
    const field = await parseMongoEjson(args[0] ?? '', 'Field')
    if (typeof field !== 'string' || !field) throw invalid('Field must be a string')
    return { kind, collection, field, filter: await objectArgument(args, 1, 'Filter') }
  }
  if (kind === 'insertOne') {
    if (args.length !== 1) throw invalid('insertOne accepts one document')
    return { kind, collection, document: await objectArgument(args, 0, 'Document') }
  }
  if (kind === 'updateMany') {
    if (args.length !== 2) throw invalid('updateMany accepts a filter and update')
    return { kind, collection, filter: await objectArgument(args, 0, 'Filter'), update: await objectArgument(args, 1, 'Update') }
  }
  if (kind === 'deleteMany') {
    if (args.length > 1) throw invalid('deleteMany accepts one filter')
    return { kind, collection, filter: await objectArgument(args, 0, 'Filter') }
  }
  if (kind === 'drop') {
    if (args.length) throw invalid('drop does not accept arguments')
    return { kind, collection }
  }
  throw invalid(`Unsupported Mongo method: ${kind}`)
}
