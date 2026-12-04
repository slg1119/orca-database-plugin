import assert from 'node:assert/strict'
import { test } from 'node:test'
import { handleCloseTabShortcut, type CloseTabShortcutEvent } from '../../../src/editor/keyboard.ts'

function keydown(overrides: Partial<Pick<CloseTabShortcutEvent, 'key' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>> = {}) {
  let defaultPrevented = false
  let immediatePropagationStopped = false
  const event: CloseTabShortcutEvent = {
    key: 'w',
    metaKey: false,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...overrides,
    preventDefault() { defaultPrevented = true },
    stopImmediatePropagation() { immediatePropagationStopped = true },
  }
  return {
    event,
    state: () => ({ defaultPrevented, immediatePropagationStopped }),
  }
}

test('Meta+W closes the active inner tab and prevents the outer close', () => {
  const key = keydown({ metaKey: true })
  const closed: string[] = []

  assert.equal(handleCloseTabShortcut(key.event, 'table:users', id => closed.push(id), true), true)
  assert.deepEqual(closed, ['table:users'])
  assert.deepEqual(key.state(), { defaultPrevented: true, immediatePropagationStopped: true })
})

test('leaves Mod+W to Orca when there is no active inner tab', () => {
  const key = keydown({ metaKey: true })
  const closed: string[] = []

  assert.equal(handleCloseTabShortcut(key.event, null, id => closed.push(id), true), false)
  assert.deepEqual(closed, [])
  assert.deepEqual(key.state(), { defaultPrevented: false, immediatePropagationStopped: false })
})

test('ignores Shift+W and Alt+W variants', () => {
  for (const modifiers of [{ shiftKey: true }, { altKey: true }]) {
    const key = keydown({ metaKey: true, ...modifiers })
    const closed: string[] = []

    assert.equal(handleCloseTabShortcut(key.event, 'console:1', id => closed.push(id), true), false)
    assert.deepEqual(closed, [])
    assert.deepEqual(key.state(), { defaultPrevented: false, immediatePropagationStopped: false })
  }
})

test('uses Ctrl+W on non-Mac platforms', () => {
  const key = keydown({ ctrlKey: true })
  const closed: string[] = []

  assert.equal(handleCloseTabShortcut(key.event, 'connection:1', id => closed.push(id), false), true)
  assert.deepEqual(closed, ['connection:1'])
  assert.deepEqual(key.state(), { defaultPrevented: true, immediatePropagationStopped: true })
})
