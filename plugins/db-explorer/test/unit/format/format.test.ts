import assert from 'node:assert/strict'
import { test } from 'node:test'
import { displayCell, formatValueText, fullValue, toCell, toTsv } from '../../../src/shared/format.ts'
import { LIMITS } from '../../../src/shared/protocol.ts'

test('text form preserves precision, booleans and lowercase binary hex', () => {
  assert.equal(formatValueText(null), '')
  assert.equal(formatValueText(false), 'false')
  assert.equal(formatValueText(true), 'true')
  assert.equal(formatValueText(42.5), '42.5')
  assert.equal(formatValueText('9007199254740993'), '9007199254740993')
  assert.equal(formatValueText(new Uint8Array([0, 15, 128, 255])), '000f80ff')
})

test('toCell truncates text only beyond the protocol limit', () => {
  const text = 'x'.repeat(LIMITS.truncateTextChars)
  assert.equal(toCell(text), text)
  assert.deepEqual(toCell(text + 'a'), { t: 'trunc', text, length: 1001 })
  for (const value of [null, '', 12, true, false]) assert.equal(toCell(value), value)
})

test('toCell previews at most 64 bytes, including empty binary', () => {
  assert.deepEqual(toCell(new Uint8Array()), { t: 'bin', size: 0, hex: '' })
  const data = new Uint8Array(65).fill(0xab)
  assert.deepEqual(toCell(data), { t: 'bin', size: 65, hex: 'ab'.repeat(64) })
  assert.deepEqual(toCell(data.subarray(64)), { t: 'bin', size: 1, hex: 'ab' })
})

test('displayCell distinguishes all cell variants', () => {
  assert.equal(displayCell(null), 'NULL')
  assert.equal(displayCell(''), '')
  assert.equal(displayCell(0), '0')
  assert.equal(displayCell(false), 'false')
  assert.equal(displayCell({ t: 'trunc', text: 'abc', length: 1001 }), 'abc…')
  assert.equal(displayCell({ t: 'bin', size: 123, hex: 'ab' }), '<binary 123 bytes>')
})

test('fullValue uses nullable text and caps binary hex at whole bytes', () => {
  assert.deepEqual(fullValue(null), { value: null, kind: 'text' })
  assert.deepEqual(fullValue(true), { value: 'true', kind: 'text' })
  assert.deepEqual(fullValue('abcdef', 4), { value: 'abcd', kind: 'text' })
  assert.deepEqual(fullValue('abcdef', 0), { value: '', kind: 'text' })
  assert.deepEqual(fullValue(new Uint8Array([1, 2, 3]), 5), { value: '0102', kind: 'hex' })
  assert.deepEqual(fullValue('a'.repeat(900_001)), { value: 'a'.repeat(900_000), kind: 'text' })
})

test('TSV quotes embedded tabs, CR/LF and double quotes without losing values', () => {
  assert.equal(toTsv([
    ['a\tb', 'line\nnext', '"quoted"', 'a\rb', null, true, new Uint8Array([0xff])],
    [' café ', 'plain', '', 0, false, null, 'end']
  ], ['a', 'b', 'c', 'd', 'e', 'f', 'g\tname']),
  'a\tb\tc\td\te\tf\t"g\tname"\n"a\tb"\t"line\nnext"\t"""quoted"""\t"a\rb"\t\ttrue\tff\n café \tplain\t\t0\tfalse\t\tend')
  assert.equal(toTsv([]), '')
  assert.equal(toTsv([], ['column']), 'column')
})

test('binary hex formatting preserves all bytes across large blocks', () => {
  const bytes = Uint8Array.from({ length: 10001 }, (_, i) => i % 256)
  assert.equal(formatValueText(bytes), Buffer.from(bytes).toString('hex'))
})
