import { scanToken } from './scanner.ts'
import type { Dialect } from './scanner.ts'

export type StatementKind = 'read' | 'session' | 'transaction' | 'write' | 'ddl' | 'unknown'

const reads = new Set(['SELECT', 'SHOW', 'DESCRIBE', 'DESC', 'VALUES', 'TABLE'])
const sessions = new Set(['SET', 'USE'])
const transactions = new Set(['BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE'])
const dml = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE'])
const writes = new Set([...dml, 'REPLACE', 'CALL', 'EXEC', 'EXECUTE', 'DO', 'COPY', 'LOAD'])
const ddl = new Set(['CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'RENAME', 'GRANT', 'REVOKE', 'COMMENT'])
const pgReadOnlySettings = new Set([
  'TRANSACTION_READ_ONLY', 'DEFAULT_TRANSACTION_READ_ONLY',
  '"TRANSACTION_READ_ONLY"', '"DEFAULT_TRANSACTION_READ_ONLY"'
])
const mysqlReadOnlySettings = new Set([
  'TRANSACTION_READ_ONLY', 'TX_READ_ONLY',
  '"TRANSACTION_READ_ONLY"', '"TX_READ_ONLY"',
  '`TRANSACTION_READ_ONLY`', '`TX_READ_ONLY`'
])

/** Quoted tokens stay whole (including quotes), so their contents cannot match keywords. */
function tokensOf(text: string, dialect: Dialect): string[] {
  const tokens: string[] = []
  for (let i = 0; i < text.length;) {
    const token = scanToken(text, i, dialect)
    if (token.kind !== 'space' && token.kind !== 'comment') {
      tokens.push(text.slice(i, token.end).toUpperCase())
    }
    i = token.end
  }
  return withoutLeadingParens(tokens)
}

function postgresSetConfigUnlocks(text: string): boolean {
  const tokens: { text: string; kind: string }[] = []
  for (let i = 0; i < text.length;) {
    const token = scanToken(text, i, 'postgres')
    if (token.kind !== 'space' && token.kind !== 'comment') {
      tokens.push({ text: text.slice(i, token.end), kind: token.kind })
    }
    i = token.end
  }

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!
    const quotedIdentifier = token.kind === 'quoted' && token.text.startsWith('"')
      ? token.text.slice(1, -1).replaceAll('""', '"')
      : null
    if (token.kind !== 'word' && quotedIdentifier === null) continue
    if ((quotedIdentifier ?? token.text).toLowerCase() !== 'set_config' || tokens[i + 1]?.text !== '(') continue

    const firstArg = tokens[i + 2]
    if (!firstArg) return true
    const raw = firstArg.text
    const stringLiteral = firstArg.kind === 'quoted'
      && (raw.startsWith("'") || /^[eE]'/.test(raw) || (raw.startsWith('$') && raw.indexOf('$', 1) > 0))
    if (!stringLiteral) return true
    if (raw.toLowerCase().includes('transaction_read_only')) return true
    if (tokens[i + 3]?.text !== ',') return true
  }
  return false
}

function withoutLeadingParens(tokens: string[]): string[] {
  let i = 0
  while (tokens[i] === '(') i++
  return tokens.slice(i)
}

function startsWith(tokens: string[], ...prefix: string[]): boolean {
  return prefix.every((word, i) => tokens[i] === word)
}

function containsPair(tokens: string[], first: string, second: string): boolean {
  return tokens.some((word, i) => word === first && tokens[i + 1] === second)
}

function topLevel(tokens: string[]): string[] {
  const result: string[] = []
  let depth = 0
  for (const token of tokens) {
    if (token === '(') {
      depth++
    } else if (token === ')') {
      if (depth === 0) break
      depth--
    } else if (depth === 0) {
      result.push(token)
    }
  }
  return result
}

function classifyExplain(tokens: string[], dialect: Dialect): StatementKind {
  let analyze = false
  let i = 1

  if (tokens[i] === '(') {
    i++
    while (i < tokens.length && tokens[i] !== ')') {
      if (tokens[i] === 'ANALYZE') {
        analyze = !['FALSE', 'OFF', '0'].includes(tokens[i + 1] ?? '')
      }
      i++
    }
    i++
  } else {
    while (tokens[i] === 'ANALYZE' || tokens[i] === 'VERBOSE') {
      if (tokens[i] === 'ANALYZE') analyze = true
      i++
    }
  }

  if (analyze) {
    const kind = classifyTokens(withoutLeadingParens(tokens.slice(i)), dialect)
    if (kind === 'write' || kind === 'ddl') return 'write'
  }
  return 'read'
}

function classifyTokens(tokens: string[], dialect: Dialect): StatementKind {
  const first = tokens[0]
  if (first === undefined) return 'unknown'

  if (first === 'WITH') {
    return tokens.some((token) => dml.has(token)) ? 'write' : 'read'
  }
  if (first === 'PRAGMA' && dialect === 'sqlite') {
    if (tokens.includes('=')) return 'write'
    const pragma = tokens[1]
    const readWithoutArgument = new Set([
      'DATABASE_LIST', 'COMPILE_OPTIONS', 'PAGE_COUNT', 'PAGE_SIZE', 'FREELIST_COUNT', 'ENCODING',
      'FOREIGN_KEYS', 'QUERY_ONLY', 'USER_VERSION', 'SCHEMA_VERSION', 'APPLICATION_ID', 'JOURNAL_MODE'
    ])
    const readWithArgument = new Set([
      'TABLE_INFO', 'TABLE_XINFO', 'INDEX_LIST', 'INDEX_INFO', 'INDEX_XINFO', 'FOREIGN_KEY_LIST',
      'INTEGRITY_CHECK', 'QUICK_CHECK'
    ])
    if (tokens[2] === '(') return readWithArgument.has(pragma ?? '') ? 'read' : 'unknown'
    return readWithoutArgument.has(pragma ?? '') ? 'read' : 'unknown'
  }
  if (first === 'RESET') return dialect === 'mysql' ? 'write' : 'session'
  if (first === 'EXPLAIN') {
    if (dialect === 'oracle' && tokens[1] === 'PLAN') return 'write'
    return classifyExplain(tokens, dialect)
  }
  if (first === 'SELECT') {
    if (containsPair(tokens, 'FOR', 'UPDATE')) return 'write'
    if ((dialect === 'postgres' || dialect === 'sqlserver' || dialect === 'clickhouse') && topLevel(tokens).includes('INTO')) return 'write'
  }
  if (reads.has(first)) return 'read'
  if (sessions.has(first) || startsWith(tokens, 'ALTER', 'SESSION')) return 'session'
  if (dialect === 'oracle' && (first === 'BEGIN' || first === 'DECLARE')) return 'unknown'
  if (transactions.has(first) || startsWith(tokens, 'START', 'TRANSACTION')) return 'transaction'
  if (writes.has(first)) return 'write'
  if (ddl.has(first)) return 'ddl'
  return 'unknown'
}

export function classify(text: string, dialect: Dialect): StatementKind {
  return classifyTokens(tokensOf(text, dialect), dialect)
}

export function isDangerous(text: string, dialect: Dialect): string | null {
  const tokens = topLevel(tokensOf(text, dialect))
  let command = 0
  if (tokens[0] === 'WITH') {
    command = tokens.findIndex((token, i) => i > 0 && (dml.has(token) || reads.has(token)))
  }
  const first = tokens[command]
  if (first === 'DROP') return tokens[command + 1] ? `DROP ${tokens[command + 1]}` : 'DROP'
  if (first === 'TRUNCATE') return 'TRUNCATE'
  if (first === 'UPDATE' || first === 'DELETE') {
    return tokens.slice(command + 1).includes('WHERE') ? null : `${first} without WHERE`
  }
  if (startsWith(tokens, 'ALTER', 'TABLE') && tokens.slice(2).includes('DROP')) {
    return 'ALTER TABLE … DROP'
  }
  return null
}

function postgresUnlocks(tokens: string[]): boolean {
  if (tokens[0] === 'RESET') {
    if (tokens[1] === 'ALL' || tokens[1] === 'ROLE' || pgReadOnlySettings.has(tokens[1] ?? '')) return true
    if (startsWith(tokens, 'RESET', 'SESSION', 'AUTHORIZATION')) return true
  }
  if (tokens[0] === 'SET') {
    const index = ['SESSION', 'LOCAL'].includes(tokens[1] ?? '') ? 2 : 1
    if (pgReadOnlySettings.has(tokens[index] ?? '')) return true
  }
  return containsPair(tokens, 'READ', 'WRITE') && (
    startsWith(tokens, 'SET', 'SESSION', 'CHARACTERISTICS', 'AS', 'TRANSACTION')
    || startsWith(tokens, 'SET', 'TRANSACTION')
    || startsWith(tokens, 'START', 'TRANSACTION')
    || tokens[0] === 'BEGIN'
  )
}

function mysqlUnlocks(tokens: string[]): boolean {
  if (tokens[0] === 'SET') {
    let index = 1
    if (tokens[index] === '@' && tokens[index + 1] === '@') index += 2
    if (tokens[index] === 'SESSION' || tokens[index] === 'GLOBAL') {
      index++
      if (tokens[index] === '.') index++
    }
    if (mysqlReadOnlySettings.has(tokens[index] ?? '')) return true
    if (tokens[index] === 'TRANSACTION') return containsPair(tokens.slice(index + 1), 'READ', 'WRITE')
  }
  return startsWith(tokens, 'START', 'TRANSACTION') && containsPair(tokens, 'READ', 'WRITE')
}

export function unlocksWrites(text: string, dialect: Dialect): boolean {
  const tokens = tokensOf(text, dialect)
  if (dialect === 'postgres') return postgresSetConfigUnlocks(text) || postgresUnlocks(tokens)
  if (dialect === 'mysql') return mysqlUnlocks(tokens)
  return startsWith(tokens, 'SET', 'TRANSACTION', 'READ', 'WRITE')
}
