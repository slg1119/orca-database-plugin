export type ConsoleRecord = { id: string; title: string; sql: string; schema: string | null }

export interface ConsoleStorage {
  get(key: string): Promise<unknown>
  set(key: string, value: ConsoleRecord[]): Promise<void>
}

function isConsoleRecord(value: unknown): value is ConsoleRecord {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.id === 'string' && typeof record.title === 'string' &&
    typeof record.sql === 'string' && (typeof record.schema === 'string' || record.schema === null)
}

export async function restoreConsole(
  storage: ConsoleStorage,
  connId: string,
  consoleId: string,
): Promise<ConsoleRecord | null> {
  const stored = await storage.get(`consoles:${connId}`)
  if (!Array.isArray(stored)) return null
  return stored.find((record): record is ConsoleRecord => isConsoleRecord(record) && record.id === consoleId) ?? null
}

export function createConsolePersistence(
  storage: ConsoleStorage,
  connId: string,
  consoleId: string,
  delayMs = 1000,
) {
  let pending: ConsoleRecord | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let writes = Promise.resolve()

  const write = () => {
    if (!pending) return writes
    const record = pending
    pending = null
    writes = writes.then(async () => {
      const stored = await storage.get(`consoles:${connId}`)
      const records = Array.isArray(stored) ? stored.filter(isConsoleRecord) : []
      await storage.set(`consoles:${connId}`, [
        ...records.filter((item) => item.id !== consoleId),
        record,
      ])
    })
    void writes.catch(() => {})
    return writes
  }

  return {
    schedule(record: ConsoleRecord) {
      pending = record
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
