import { mergeOrcadb, parseOrcadb, serializeOrcadb, type OrcadbDoc } from '../../shared/orcadb.ts'

export type DocValue = { raw: string; parsed: OrcadbDoc | null; error: string | null }
export type DocContent = { kind: 'text'; text: string } | { kind: 'bytes'; bytes: ArrayBuffer }
export type DocSessionLike<T> = {
  readonly value: T
  readonly readOnly: boolean
  change(value: T): void
  onReplace(handler: (value: T) => void): { dispose(): void }
}

export function decodeDoc(content: DocContent): DocValue {
  if (content.kind !== 'text') return { raw: '', parsed: null, error: 'This editor expects a text .orcadb file' }
  const parsed = parseOrcadb(content.text)
  return parsed.ok
    ? { raw: content.text, parsed: parsed.doc, error: null }
    : { raw: content.text, parsed: null, error: parsed.error }
}

export function encodeDoc(value: DocValue): DocContent {
  return { kind: 'text', text: value.parsed ? serializeOrcadb(value.parsed) : value.raw }
}

export function mergeDoc(base: DocValue, outside: DocValue, mine: DocValue): DocValue {
  if (base.parsed && outside.parsed && mine.parsed) {
    const merged = mergeOrcadb(base.parsed, outside.parsed, mine.parsed)
    return { raw: serializeOrcadb(merged), parsed: merged, error: null }
  }
  return outside
}

/** Reads the already-decoded session value and subscribes to replacements without scheduling edits. */
export function subscribeDocSession<T>(session: DocSessionLike<T>, receive: (value: T) => void): { dispose(): void } {
  receive(session.value)
  return session.onReplace(receive)
}
