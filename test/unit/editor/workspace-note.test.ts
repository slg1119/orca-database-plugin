import assert from 'node:assert/strict'
import { test } from 'node:test'
import { watchWorkspaceNoteEvents } from '../../../src/editor/workspace-note.ts'

class FakeEventSource {
  private readonly listeners = new Map<string, Set<() => void>>()

  addEventListener(type: string, listener: () => void): void {
    const listeners = this.listeners.get(type) ?? new Set()
    listeners.add(listener)
    this.listeners.set(type, listeners)
  }

  removeEventListener(type: string, listener: () => void): void {
    this.listeners.get(type)?.delete(listener)
  }

  emit(type: string): void {
    for (const listener of this.listeners.get(type) ?? []) listener()
  }
}

class FakeDocument extends FakeEventSource {
  visibilityState = 'visible'
}

test('workspace-open events report the initial frame and throttle focus/visibility changes for two seconds', () => {
  let now = 10_000
  let reports = 0
  const page = new FakeDocument()
  const window = new FakeEventSource()
  const stop = watchWorkspaceNoteEvents(() => { reports++ }, page, window, () => now)

  assert.equal(reports, 1)
  now = 11_999
  window.emit('focus')
  page.emit('visibilitychange')
  assert.equal(reports, 1)

  page.visibilityState = 'hidden'
  now = 12_000
  page.emit('visibilitychange')
  assert.equal(reports, 1)

  page.visibilityState = 'visible'
  page.emit('visibilitychange')
  window.emit('focus')
  assert.equal(reports, 2)

  now = 13_999
  window.emit('focus')
  assert.equal(reports, 2)
  now = 14_000
  window.emit('focus')
  assert.equal(reports, 3)

  stop()
  now = 16_000
  window.emit('focus')
  assert.equal(reports, 3)
})
