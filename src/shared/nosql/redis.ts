export type RedisCommand = { name: string; args: string[] }
export type RedisKeyTree =
  | { kind: 'folder'; name: string; path: string; children: RedisKeyTree[] }
  | { kind: 'key'; name: string; key: string; type: string; ttl: number }

const readCommands = new Set([
  'GET', 'MGET', 'STRLEN', 'GETRANGE', 'GETBIT', 'BITCOUNT', 'BITPOS', 'HGET', 'HMGET',
  'HGETALL', 'HEXISTS', 'HKEYS', 'HVALS', 'HLEN', 'HSCAN', 'LLEN', 'LRANGE', 'LINDEX',
  'SCARD', 'SMEMBERS', 'SISMEMBER', 'SMISMEMBER', 'SSCAN', 'ZCARD', 'ZRANGE', 'ZREVRANGE',
  'ZRANK', 'ZREVRANK', 'ZSCORE', 'ZMSCORE', 'ZSCAN', 'XLEN', 'XRANGE', 'XREVRANGE',
  'TYPE', 'TTL', 'PTTL', 'EXISTS', 'DBSIZE', 'INFO', 'PING', 'TIME', 'SCAN'
])

function commandError(message: string): Error {
  return Object.assign(new Error(message), { code: 'invalid' })
}

/** Tokenizes one Redis command. It supports single or double quotes and backslash escapes. */
export function parseRedisCommand(line: string): RedisCommand {
  if (typeof line !== 'string' || !line.trim()) throw commandError('Enter one Redis command')
  if (/[\r\n]/.test(line)) throw commandError('Run one Redis command at a time')
  const tokens: string[] = []
  let token = ''
  let quote: '"' | "'" | null = null
  let escaped = false
  let started = false
  for (const char of line.trim()) {
    if (escaped) {
      token += char === 'n' ? '\n' : char === 'r' ? '\r' : char === 't' ? '\t' : char
      escaped = false
      started = true
    } else if (char === '\\') {
      escaped = true
      started = true
    } else if (quote) {
      if (char === quote) quote = null
      else token += char
      started = true
    } else if (char === '"' || char === "'") {
      quote = char
      started = true
    } else if (/\s/.test(char)) {
      if (started) tokens.push(token), token = '', started = false
    } else {
      token += char
      started = true
    }
  }
  if (escaped) throw commandError('Command ends with an incomplete escape')
  if (quote) throw commandError('Command contains an unclosed quote')
  if (started) tokens.push(token)
  const name = tokens.shift()?.toUpperCase()
  if (!name) throw commandError('Enter one Redis command')
  return { name, args: tokens }
}

export function redisCommandRequiresConfirmation(command: RedisCommand): boolean {
  return !isRedisReadCommand(command)
}

export function isRedisReadCommand(command: RedisCommand): boolean {
  if (command.name === 'MEMORY') return command.args[0]?.toUpperCase() === 'USAGE'
  if (command.name === 'COMMAND') return command.args[0]?.toUpperCase() === 'INFO'
  if (command.name === 'SCRIPT') return command.args[0]?.toUpperCase() === 'EXISTS'
  return readCommands.has(command.name)
}

export function groupRedisKeys(keys: readonly { key: string; type: string; ttl: number }[]): RedisKeyTree[] {
  type MutableNode =
    | { kind: 'folder'; name: string; path: string; children: Map<string, MutableNode> }
    | { kind: 'key'; name: string; key: string; type: string; ttl: number }
  const roots = new Map<string, MutableNode>()
  for (const item of keys) {
    const segments = item.key.split(':')
    let currentMap = roots as Map<string, MutableNode>
    let path = ''
    for (const segment of segments.slice(0, -1)) {
      path = path ? `${path}:${segment}` : segment
      let folder = currentMap.get(segment)
      if (!folder || folder.kind !== 'folder') {
        folder = { kind: 'folder', name: segment, path, children: new Map() }
        currentMap.set(segment, folder)
      }
      currentMap = folder.children
    }
    const name = segments.at(-1) ?? item.key
    currentMap.set(name, { kind: 'key', name, key: item.key, type: item.type, ttl: item.ttl })
  }
  const convert = (node: MutableNode): RedisKeyTree => node.kind === 'key' ? node : {
    kind: 'folder', name: node.name, path: node.path,
    children: [...node.children.values()].map(convert).sort((a, b) => a.name.localeCompare(b.name))
  }
  return [...roots.values()].map(convert).sort((a, b) => a.name.localeCompare(b.name))
}

export function formatRedisString(value: string): { text: string; json: boolean } {
  try {
    return { text: JSON.stringify(JSON.parse(value), null, 2), json: true }
  } catch {
    return { text: value, json: false }
  }
}
