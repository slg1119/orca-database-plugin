import type { JobState, StatementResult } from '../../shared/protocol.ts'
import { LIMITS, parseAppError } from '../../shared/protocol.ts'
import { statementsAt, type Dialect } from '../../shared/sql/index.ts'

export type RunTarget = { sql: string; baseOffset: number }
export type RunMode = 'statement' | 'script'

export function selectRunTarget(
  sql: string,
  dialect: Dialect,
  selection: { from: number; to: number },
  mode: RunMode = 'statement',
): RunTarget | null {
  if (mode === 'script') return sql.trim().length === 0 ? null : { sql, baseOffset: 0 }

  const statements = statementsAt(sql, dialect, selection)
  const first = statements[0]
  const last = statements.at(-1)
  if (!first || !last) return null
  return { sql: sql.slice(first.start, last.end), baseOffset: first.start }
}

/** Converts a statement-local, zero-based driver position to an editor document offset. */
export function mapErrorPosition(
  baseOffset: number,
  statementRange: readonly [number, number],
  position: number | undefined,
): number | null {
  if (position === undefined || !Number.isFinite(position) || position < 0) return null
  return baseOffset + statementRange[0] + position
}

const terminalStates = new Set<JobState['state']>(['done', 'error', 'cancelled'])

function mergeStatement(previous: StatementResult | undefined, incoming: StatementResult): StatementResult {
  if (!previous) return incoming
  return {
    ...previous,
    ...incoming,
    outcome: previous.outcome ?? incoming.outcome,
    elapsedMs: previous.outcome === null && incoming.outcome === null
      ? Math.max(previous.elapsedMs, incoming.elapsedMs)
      : previous.outcome === null ? incoming.elapsedMs : previous.elapsedMs,
  }
}

/** Merges duplicate and out-of-order worker updates while keeping terminal state monotonic. */
export function reduceJobState(previous: JobState | null, incoming: JobState): JobState {
  if (!previous || previous.jobId !== incoming.jobId) return incoming

  const merged = new Map<number, StatementResult>()
  for (const statement of previous.statements) merged.set(statement.index, statement)
  for (const statement of incoming.statements) {
    merged.set(statement.index, mergeStatement(merged.get(statement.index), statement))
  }

  const keepPreviousState = terminalStates.has(previous.state)
  return {
    ...previous,
    ...(keepPreviousState ? {} : incoming),
    state: keepPreviousState ? previous.state : incoming.state,
    currentIndex: Math.max(previous.currentIndex, incoming.currentIndex),
    statements: [...merged.values()].sort((left, right) => left.index - right.index),
    ...(previous.sessionReset || incoming.sessionReset ? { sessionReset: true } : {}),
  }
}

export type QueryHistoryEntry = { sql: string; at: string; elapsedMs: number; ok: boolean; driver?: import('../../shared/model.ts').DriverId }
export type QueryConfirmationOptions = {
  title: string
  message: string
  confirmLabel: string
  danger: true
}
export type ConfirmationResult =
  | { kind: 'started'; jobId: string }
  | { kind: 'read_only'; message: string }
  | { kind: 'cancelled' }
  | { kind: 'error'; code: string; message: string }

export async function runQueryWithConfirmation<T extends { confirmed: boolean }>(
  request: (input: T) => Promise<{ jobId: string }>,
  input: T,
  confirm: (options: QueryConfirmationOptions) => Promise<boolean>,
): Promise<ConfirmationResult> {
  try {
    return { kind: 'started', ...(await request({ ...input, confirmed: false })) }
  } catch (error) {
    const parsed = parseAppError(error)
    if (parsed.code === 'read_only') return { kind: 'read_only', message: parsed.message }
    if (parsed.code !== 'confirm_required') {
      return { kind: 'error', code: parsed.code, message: parsed.message }
    }

    let accepted: boolean
    try {
      accepted = await confirm({
        title: 'Confirm dangerous SQL',
        message: `Review the reason before continuing:\n\n• ${parsed.message}`,
        confirmLabel: 'Run anyway',
        danger: true,
      })
    } catch (confirmError) {
      const confirmation = parseAppError(confirmError)
      return { kind: 'error', code: confirmation.code, message: confirmation.message }
    }
    if (!accepted) return { kind: 'cancelled' }

    try {
      return { kind: 'started', ...(await request({ ...input, confirmed: true })) }
    } catch (retryError) {
      const retry = parseAppError(retryError)
      if (retry.code === 'read_only') return { kind: 'read_only', message: retry.message }
      return { kind: 'error', code: retry.code, message: retry.message }
    }
  }
}

export function appendHistory<T extends QueryHistoryEntry>(
  entries: readonly T[],
  entry: T,
  cap: number = LIMITS.historyEntries,
): T[] {
  const withoutPreviousDuplicate = entries[0]?.sql === entry.sql ? entries.slice(1) : entries
  return [entry, ...withoutPreviousDuplicate].slice(0, Math.max(0, cap))
}

export function searchHistory<T extends QueryHistoryEntry>(entries: readonly T[], query: string): T[] {
  const term = query.trim().toLocaleLowerCase()
  if (!term) return [...entries]
  return entries.filter((entry) => entry.sql.toLocaleLowerCase().includes(term))
}

export function normalizeMaxRows(value: number): typeof LIMITS.maxRowsChoices[number] {
  return LIMITS.maxRowsChoices.includes(value as typeof LIMITS.maxRowsChoices[number])
    ? value as typeof LIMITS.maxRowsChoices[number]
    : LIMITS.defaultMaxRows
}
