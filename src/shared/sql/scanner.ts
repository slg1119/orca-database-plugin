export type Dialect = 'postgres' | 'mysql' | 'oracle' | 'sqlite' | 'sqlserver' | 'clickhouse'

type TokenKind = 'space' | 'comment' | 'word' | 'quoted' | 'symbol'
type Token = { kind: TokenKind; end: number }

export function isSpace(char: string | undefined): boolean {
  if (char === undefined) return false
  const code = char.charCodeAt(0)
  return code === 32 || (code >= 9 && code <= 13) || (code >= 128 && /\s/u.test(char))
}

function isWordChar(char: string): boolean {
  const code = char.charCodeAt(0)
  return (code >= 65 && code <= 90)
    || (code >= 97 && code <= 122)
    || (code >= 48 && code <= 57)
    || char === '_' || char === '$'
    || (code >= 128 && !isSpace(char))
}

function quotedEnd(sql: string, start: number, backslash: boolean): number {
  const quote = sql[start]!
  let i = start + 1
  if (!backslash) {
    while (i < sql.length) {
      const end = sql.indexOf(quote, i)
      if (end < 0) break
      if (sql[end + 1] !== quote) return end + 1
      i = end + 2
    }
    return sql.length
  }
  while (i < sql.length) {
    if (sql[i] === '\\') {
      i += 2
    } else if (sql[i] === quote) {
      if (sql[i + 1] !== quote) return i + 1
      i += 2
    } else {
      i++
    }
  }
  return sql.length
}

function bracketedEnd(sql: string, start: number): number {
  const end = sql.indexOf(']', start + 1)
  return end < 0 ? sql.length : end + 1
}

function lineEnd(sql: string, start: number): number {
  let i = start
  while (i < sql.length && sql[i] !== '\r' && sql[i] !== '\n') i++
  return i
}

function blockCommentEnd(sql: string, start: number, nested: boolean): number {
  if (!nested) {
    const end = sql.indexOf('*/', start + 2)
    return end < 0 ? sql.length : end + 2
  }
  let depth = 1
  let i = start + 2
  while (i < sql.length) {
    if (sql.startsWith('*/', i)) {
      i += 2
      if (--depth === 0) return i
    } else if (sql.startsWith('/*', i)) {
      depth++
      i += 2
    } else {
      i++
    }
  }
  return sql.length
}

const dollarTag = /\$(?:[\p{L}_][\p{L}\p{N}_]*)?\$/uy
const qPrefix = /n?q'/iy

/** A token always advances, even for unfinished strings/comments at EOF. */
export function scanToken(sql: string, start: number, dialect: Dialect, delimiter?: string): Token {
  const char = sql[start]!
  const mysql = dialect === 'mysql'
  const clickhouse = dialect === 'clickhouse'
  const pg = dialect === 'postgres'
  const sqlite = dialect === 'sqlite'

  if (isSpace(char)) {
    let end = start + 1
    while (isSpace(sql[end])) end++
    return { kind: 'space', end }
  }

  if ((char === '-' && sql[start + 1] === '-'
      && (!mysql || sqlite || start + 2 === sql.length || isSpace(sql[start + 2])))
      || (mysql && char === '#')) {
    return { kind: 'comment', end: lineEnd(sql, start) }
  }

  if (char === '/' && sql[start + 1] === '*') {
    return { kind: 'comment', end: blockCommentEnd(sql, start, pg) }
  }

  if (sqlite && char === '[') return { kind: 'quoted', end: bracketedEnd(sql, start) }

  if (char === "'" || char === '"' || ((mysql || sqlite) && char === '`')) {
    return { kind: 'quoted', end: quotedEnd(sql, start, (mysql || clickhouse) && char !== '`') }
  }

  if (pg && (char === 'e' || char === 'E') && sql[start + 1] === "'") {
    return { kind: 'quoted', end: quotedEnd(sql, start + 1, true) }
  }

  if (pg && char === '$') {
    dollarTag.lastIndex = start
    const tag = dollarTag.exec(sql)?.[0]
    if (tag !== undefined) {
      const close = sql.indexOf(tag, start + tag.length)
      return { kind: 'quoted', end: close < 0 ? sql.length : close + tag.length }
    }
  }

  if (dialect === 'oracle' && (char === 'q' || char === 'Q' || char === 'n' || char === 'N')) {
    qPrefix.lastIndex = start
    const prefix = qPrefix.exec(sql)
    if (prefix !== null && qPrefix.lastIndex < sql.length) {
      const open = String.fromCodePoint(sql.codePointAt(qPrefix.lastIndex)!)
      const close = ({ '[': ']', '{': '}', '(': ')', '<': '>' } as Record<string, string>)[open] ?? open
      const closing = close + "'"
      const end = sql.indexOf(closing, qPrefix.lastIndex + open.length)
      return { kind: 'quoted', end: end < 0 ? sql.length : end + closing.length }
    }
  }

  if (dialect === 'sqlserver' && char === '[') {
    let end = start + 1
    while (end < sql.length) {
      if (sql[end] === ']') {
        if (sql[end + 1] === ']') end += 2
        else return { kind: 'quoted', end: end + 1 }
      } else end++
    }
    return { kind: 'quoted', end: sql.length }
  }

  if (dialect === 'clickhouse' && char.charCodeAt(0) === 96) {
    return { kind: 'quoted', end: quotedEnd(sql, start, false) }
  }

  if (isWordChar(char)) {
    let end = start + 1
    while (end < sql.length && isWordChar(sql[end]!)
           && (delimiter === undefined || !sql.startsWith(delimiter, end))) end++
    return { kind: 'word', end }
  }

  return { kind: 'symbol', end: start + 1 }
}
