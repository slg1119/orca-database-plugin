import { signal, type Signal } from '@preact/signals'
import type { ConnectionConfig } from '../../shared/model.ts'
import { emptyDoc, mergeOrcadb, parseOrcadb, serializeOrcadb, type OrcadbDoc } from '../../shared/orcadb.ts'

type DocValue = { raw: string; parsed: OrcadbDoc | null; error: string | null }
export type DocSession = {
  readonly value: DocValue
  readonly readOnly: boolean
  change(value: DocValue): void
  onReplace(handler: (value: DocValue) => void): { dispose(): void }
}

export const doc: Signal<OrcadbDoc> = signal(emptyDoc())
export const docError: Signal<string | null> = signal(null)
export const readOnlyDoc: Signal<boolean> = signal(false)

let session: DocSession | null = null
let rawText = ''

export function decodeDoc(text: string): DocValue {
  const parsed = parseOrcadb(text)
  return parsed.ok
    ? { raw: text, parsed: parsed.doc, error: null }
    : { raw: text, parsed: null, error: parsed.error }
}

export function encodeDoc(value: DocValue): string {
  return value.parsed ? serializeOrcadb(value.parsed) : value.raw
}

export function mergeDoc(base: DocValue, outside: DocValue, mine: DocValue): DocValue {
  if (base.parsed && outside.parsed && mine.parsed) {
    const merged = mergeOrcadb(base.parsed, outside.parsed, mine.parsed)
    return { raw: serializeOrcadb(merged), parsed: merged, error: null }
  }
  if (!mine.parsed) return outside
  if (!outside.parsed) return mine
  return outside
}

function showValue(value: DocValue): void {
  rawText = value.raw
  docError.value = value.error
  if (value.parsed) doc.value = value.parsed
}

export function connectDocSession(next: DocSession): void {
  session = next
  readOnlyDoc.value = next.readOnly
  showValue(next.value)
  next.onReplace(showValue)
}

export function connection(connId: string): ConnectionConfig | undefined {
  return doc.value.connections.find(item => item.id === connId)
}

export function updateDoc(mutate: (draft: OrcadbDoc) => OrcadbDoc): void {
  if (!session || session.readOnly || docError.value) return
  const next = mutate(structuredClone(doc.value))
  doc.value = next
  rawText = serializeOrcadb(next)
  docError.value = null
  session.change({ raw: rawText, parsed: next, error: null })
}

export function getRawDocText(): string {
  return rawText
}
