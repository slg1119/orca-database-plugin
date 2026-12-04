import { scanToken } from './scanner.ts'
import type { Dialect } from './scanner.ts'

export type StatementKind = 'read' | 'session' | 'transaction' | 'write' | 'ddl' | 'unknown'

const reads = new Set(['SELECT', 'SHOW', 'DESCRIBE', 'DESC', 'VALUES', 'TABLE'])
const sessions = new Set(['SET', 'USE'])
const transactions = new Set(['BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'RELEASE'])
const dml = new Set(['INSERT', 'UPDATE', 'DELETE', 'MERGE'])
const writes = new Set([...dml, 'REPLACE', 'CALL', 'EXEC', 'EXECUTE', 'DO', 'COPY', 'LOAD'])
const ddl = new Set(['CREATE', 'ALTER', 'DROP', 'TRUNCATE', 'RENAME', 'GRANT', 'REVOKE', 'COMMENT'])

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
  if (first === 'RESET') return dialect === 'mysql' ? 'write' : 'session'
  if (first === 'EXPLAIN') {
    if (dialect === 'oracle' && tokens[1] === 'PLAN') return 'write'
    return classifyExplain(tokens, dialect)
  }
  if (first === 'SELECT') {
    if (containsPair(tokens, 'FOR', 'UPDATE')) return 'write'
    if (dialect === 'postgres' && topLevel(tokens).includes('INTO')) return 'write'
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

function setsOff(tokens: string[], index: number, allowTo: boolean): boolean {
  const operator = tokens[index]
  const value = tokens[index + 1] ?? ''
  return (operator === '=' || (allowTo && operator === 'TO'))
    && ['OFF', 'FALSE', '0', "'OFF'", "'FALSE'", "'0'"].includes(value)
}

function postgresUnlocks(tokens: string[]): boolean {
  if (tokens[0] === 'RESET') {
    if (['ALL', 'ROLE', 'DEFAULT_TRANSACTION_READ_ONLY', '"DEFAULT_TRANSACTION_READ_ONLY"'].includes(tokens[1] ?? '')) return true
    if (startsWith(tokens, 'RESET', 'SESSION', 'AUTHORIZATION')) return true
  }
  if (tokens[0] === 'SET') {
    const index = ['SESSION', 'LOCAL'].includes(tokens[1] ?? '') ? 2 : 1
    if (['DEFAULT_TRANSACTION_READ_ONLY', '"DEFAULT_TRANSACTION_READ_ONLY"'].includes(tokens[index] ?? '')) {
      return setsOff(tokens, index + 1, true)
    }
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
    if (tokens[index] === 'TRANSACTION_READ_ONLY') return setsOff(tokens, index + 1, false)
    if (tokens[index] === 'TRANSACTION') return containsPair(tokens.slice(index + 1), 'READ', 'WRITE')
  }
  return startsWith(tokens, 'START', 'TRANSACTION') && containsPair(tokens, 'READ', 'WRITE')
}

export function unlocksWrites(text: string, dialect: Dialect): boolean {
  const tokens = tokensOf(text, dialect)
  if (dialect === 'postgres') return postgresUnlocks(tokens)
  if (dialect === 'mysql') return mysqlUnlocks(tokens)
  return startsWith(tokens, 'SET', 'TRANSACTION', 'READ', 'WRITE')
}
