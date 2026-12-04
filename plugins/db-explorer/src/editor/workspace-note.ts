type EventSource = {
  addEventListener(type: string, listener: () => void): void
  removeEventListener(type: string, listener: () => void): void
}

type VisibilitySource = EventSource & { visibilityState: string }

const MIN_NOTE_INTERVAL_MS = 2_000

export function watchWorkspaceNoteEvents(
  noteOpened: () => void,
  page: VisibilitySource,
  focusedWindow: EventSource,
  now: () => number = Date.now
): () => void {
  let lastNoteAt = Number.NEGATIVE_INFINITY

  const noteThrottled = (): void => {
    const currentTime = now()
    if (currentTime - lastNoteAt < MIN_NOTE_INTERVAL_MS) return
    lastNoteAt = currentTime
    noteOpened()
  }
  const onVisibilityChange = (): void => {
    if (page.visibilityState === 'visible') noteThrottled()
  }

  page.addEventListener('visibilitychange', onVisibilityChange)
  focusedWindow.addEventListener('focus', noteThrottled)
  noteThrottled()

  return () => {
    page.removeEventListener('visibilitychange', onVisibilityChange)
    focusedWindow.removeEventListener('focus', noteThrottled)
  }
}
