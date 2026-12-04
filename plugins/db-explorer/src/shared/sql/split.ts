import { isSpace, scanToken } from './scanner.ts'
import type { Dialect } from './scanner.ts'

/** A range into the original script, excluding its terminator. */
export type Statement = { text: string; start: number; end: number }

const delimiterLine = /DELIMITER[^\S\r\n]+(\S+)[^\S\r\n]*(?=\r|\n|$)/iy
const slashLine = /\/[^\S\r\n]*(?=\r|\n|$)/y

const goLine = /GO[ \t]*(?=\r|\n|$)/iy

function atLineStart(sql: string, offset: number): boolean {
  for (let i = offset - 1; i >= 0; i--) {
    if (sql[i] === '\r' || sql[i] === '\n') break
    if (!isSpace(sql[i])) return false
  }
  return true
}

const plsqlUnits = new Set(['PROCEDURE', 'FUNCTION', 'PACKAGE', 'TRIGGER', 'TYPE'])

function isPlsqlPrefix(words: string[]): boolean {
  if (words[0] === 'BEGIN' || words[0] === 'DECLARE') return true
  if (words[0] !== 'CREATE') return false

  let i = 1
  if (words[i] === 'OR' && words[i + 1] === 'REPLACE') i += 2
  if (words[i] === 'EDITIONABLE' || words[i] === 'NONEDITIONABLE') i++
  return plsqlUnits.has(words[i] ?? '')
}

export function splitStatements(sql: string, dialect: Dialect): Statement[] {
  const statements: Statement[] = []
  const oracle = dialect === 'oracle'
  const mysql = dialect === 'mysql'
  const sqlserver = dialect === 'sqlserver'
  let delimiter = ';'
  let start = -1
  let hasContent = false
  let plsql = false
  let checkPlsql = oracle
  const prefix: string[] = []

  function emit(boundary: number): void {
    if (hasContent) {
      let end = boundary
      while (end > start && isSpace(sql[end - 1])) end--
      statements.push({ text: sql.slice(start, end), start, end })
    }
    start = -1
    hasContent = false
    plsql = false
    checkPlsql = oracle
    prefix.length = 0
  }

  for (let i = 0; i < sql.length;) {
    const char = sql[i]

    // Client script commands are recognized only outside tokens and on their own lines.
    if (mysql && (char === 'D' || char === 'd') && atLineStart(sql, i)) {
      delimiterLine.lastIndex = i
      const directive = delimiterLine.exec(sql)
      if (directive !== null) {
        emit(i)
        delimiter = directive[1]!
        i = delimiterLine.lastIndex
        continue
      }
    }

    if (oracle && char === '/' && atLineStart(sql, i)) {
      slashLine.lastIndex = i
      if (slashLine.test(sql)) {
        emit(i)
        i = slashLine.lastIndex
        continue
      }
    }

    if (sqlserver && (char === 'G' || char === 'g') && atLineStart(sql, i)) {
      goLine.lastIndex = i
      if (goLine.test(sql)) {
        emit(i)
        i = goLine.lastIndex
        continue
      }
    }

    if (!plsql && sql.startsWith(delimiter, i)) {
      emit(i)
      i += delimiter.length
      continue
    }

    const token = scanToken(sql, i, dialect, delimiter === ';' ? undefined : delimiter)
    if (token.kind !== 'space') {
      if (start < 0) start = i
      if (token.kind !== 'comment') {
        hasContent = true
        if (checkPlsql) {
          prefix.push(token.kind === 'word' ? sql.slice(i, token.end).toUpperCase() : '')
          plsql = isPlsqlPrefix(prefix)
          checkPlsql = !plsql && prefix[0] === 'CREATE' && prefix.length < 5
        }
      }
    }
    i = token.end
  }

  emit(sql.length)
  return statements
}
