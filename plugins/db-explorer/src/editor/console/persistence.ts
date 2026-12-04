export type ConsoleRecord = { id: string; title: string; sql: string; schema: string | null; updatedAt?: number }

export interface ConsoleMirror {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export interface ConsoleStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: ConsoleRecord[]): Promise<void>
}

export const consolePersistenceDelayMs = 150

function defaultConsoleMirror(): ConsoleMirror | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage
  } catch {
    return null
  }
}

function mirrorKey(connId: string, consoleId: string): string {
  return `db-explorer:console:${connId}:${consoleId}`
}

export function bindConsoleFlushTriggers(
  flush: () => Promise<void>,
  subscribeEditorFlush: (handler: () => Promise<void>) => { dispose(): void },
  pageTarget: Pick<EventTarget, 'addEventListener' | 'removeEventListener'> = window,
  visibilityTarget: Pick<Document, 'visibilityState' | 'addEventListener' | 'removeEventListener'> = document,
  editorTarget?: Pick<EventTarget, 'addEventListener' | 'removeEventListener'>,
) {
  const flushWithoutWaiting = () => { void flush().catch(() => undefined) }
  const onVisibilityChange = () => {
    if (visibilityTarget.visibilityState === 'hidden') flushWithoutWaiting()
  }
  const editorFlush = subscribeEditorFlush(flush)
  pageTarget.addEventListener('pagehide', flushWithoutWaiting)
  visibilityTarget.addEventListener('visibilitychange', onVisibilityChange)
  editorTarget?.addEventListener('focusout', flushWithoutWaiting)

  return {
    dispose() {
      pageTarget.removeEventListener('pagehide', flushWithoutWaiting)
      visibilityTarget.removeEventListener('visibilitychange', onVisibilityChange)
      editorTarget?.removeEventListener('focusout', flushWithoutWaiting)
      editorFlush.dispose()
    },
  }
}

function isConsoleRecord(value: unknown): value is ConsoleRecord {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.id === 'string' && typeof record.title === 'string' &&
    typeof record.sql === 'string' && (typeof record.schema === 'string' || record.schema === null) &&
    (record.updatedAt === undefined || (typeof record.updatedAt === 'number' && Number.isFinite(record.updatedAt)))
}

function readMirror(mirror: ConsoleMirror | null, key: string): ConsoleRecord | null {
  if (!mirror) return null
  try {
    const encoded = mirror.getItem(key)
    if (!encoded) return null
    const record: unknown = JSON.parse(encoded)
    return isConsoleRecord(record) && typeof record.updatedAt === 'number' ? record : null
  } catch {
    return null
  }
}

function writeMirror(mirror: ConsoleMirror | null, key: string, record: ConsoleRecord): void {
  try {
    mirror?.setItem(key, JSON.stringify(record))
  } catch {
    // The debounced Orca storage remains available when localStorage is unavailable or full.
  }
}

async function replaceConsoleRecord(
  storage: ConsoleStorage,
  connId: string,
  consoleId: string,
  record: ConsoleRecord,
): Promise<void> {
  const stored = await storage.get(`consoles:${connId}`)
  const records = Array.isArray(stored) ? stored.filter(isConsoleRecord) : []
  await storage.set(`consoles:${connId}`, [...records.filter(item => item.id !== consoleId), record])
}

export async function restoreConsole(
  storage: ConsoleStorage,
  connId: string,
  consoleId: string,
  mirror: ConsoleMirror | null = defaultConsoleMirror(),
): Promise<ConsoleRecord | null> {
  let storedRecord: ConsoleRecord | null = null
  try {
    const stored = await storage.get(`consoles:${connId}`)
    if (Array.isArray(stored)) {
      storedRecord = stored.find((record): record is ConsoleRecord => isConsoleRecord(record) && record.id === consoleId) ?? null
    }
  } catch {
    // A valid local mirror can still restore the console when Orca storage is unavailable.
  }

  const key = mirrorKey(connId, consoleId)
  const mirroredRecord = readMirror(mirror, key)
  if (mirroredRecord && (!storedRecord || (mirroredRecord.updatedAt ?? 0) >= (storedRecord.updatedAt ?? 0))) {
    try {
      await replaceConsoleRecord(storage, connId, consoleId, mirroredRecord)
    } catch {
      // Keep the synchronously stored mirror available for the next open.
    }
    return mirroredRecord
  }

  if (storedRecord) writeMirror(mirror, key, { ...storedRecord, updatedAt: storedRecord.updatedAt ?? 0 })
  return storedRecord
}

export function createConsolePersistence(
  storage: ConsoleStorage,
  connId: string,
  consoleId: string,
  delayMs = consolePersistenceDelayMs,
  mirror: ConsoleMirror | null = defaultConsoleMirror(),
  now: () => number = Date.now,
) {
  let pending: ConsoleRecord | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let writes = Promise.resolve()
  let lastUpdatedAt = readMirror(mirror, mirrorKey(connId, consoleId))?.updatedAt ?? 0

  const withTimestamp = (record: ConsoleRecord): ConsoleRecord => {
    lastUpdatedAt = Math.max(now(), lastUpdatedAt + 1)
    return { ...record, updatedAt: lastUpdatedAt }
  }
  const saveMirror = (record: ConsoleRecord): ConsoleRecord => {
    const timestamped = withTimestamp(record)
    writeMirror(mirror, mirrorKey(connId, consoleId), timestamped)
    return timestamped
  }

  const write = () => {
    if (!pending) return writes
    const record = pending
    pending = null
    writes = writes.then(() => replaceConsoleRecord(storage, connId, consoleId, record))
    void writes.catch(() => {})
    return writes
  }

  return {
    writeMirror: saveMirror,
    observe(record: ConsoleRecord) {
      if (typeof record.updatedAt === 'number') lastUpdatedAt = Math.max(lastUpdatedAt, record.updatedAt)
    },
    schedule(record: ConsoleRecord) {
      pending = saveMirror(record)
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        void write()
      }, delayMs)
    },
    async flush() {
      if (timer !== null) clearTimeout(timer)
      timer = null
      await write()
      await writes
    },
    dispose() {
      if (timer !== null) clearTimeout(timer)
      timer = null
    },
  }
}

export async function runAfterConsolePersistence<T>(
  persistence: ReturnType<typeof createConsolePersistence>,
  record: ConsoleRecord,
  run: () => Promise<T>,
): Promise<T> {
  persistence.schedule(record)
  await persistence.flush()
  return run()
}
