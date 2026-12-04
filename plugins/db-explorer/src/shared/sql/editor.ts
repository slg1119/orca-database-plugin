import { splitStatements } from './split.ts'
import type { Statement } from './split.ts'
import type { Dialect } from './scanner.ts'

export function statementsAt(
  sql: string,
  dialect: Dialect,
  selection: { from: number; to: number },
): Statement[] {
  const from = Math.min(selection.from, selection.to)
  const to = Math.max(selection.from, selection.to)

  if (from !== to) {
    return splitStatements(sql.slice(from, to), dialect).map(({ text, start, end }) => ({
      text,
      start: start + from,
      end: end + from,
    }))
  }

  let previous: Statement | undefined
  for (const statement of splitStatements(sql, dialect)) {
    if (from < statement.start) break
    if (from < statement.end) return [statement]
    previous = statement
  }
  return previous === undefined ? [] : [previous]
}

export function quoteIdent(name: string, dialect: Dialect): string {
  if (dialect === 'sqlserver') return '[' + name.replaceAll(']', ']]') + ']'
  const quote = dialect === 'mysql' || dialect === 'clickhouse' ? String.fromCharCode(96) : '"'
  return quote + name.replaceAll(quote, quote + quote) + quote
}
