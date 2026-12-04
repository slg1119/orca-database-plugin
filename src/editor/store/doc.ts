import { signal, type Signal } from '@preact/signals'
import type { ConnectionConfig } from '../../shared/model.ts'
import { emptyDoc, serializeOrcadb, type OrcadbDoc } from '../../shared/orcadb.ts'
import {
  changeAndFlushDocSession,
  formatDocFlushError,
  subscribeDocSession,
  type FlushableDocSessionLike,
  type DocValue,
} from './doc-model.ts'
export { decodeDoc, encodeDoc, mergeDoc } from './doc-model.ts'
export type { DocContent, DocValue } from './doc-model.ts'

export type DocSession = FlushableDocSessionLike<DocValue>

export const doc: Signal<OrcadbDoc> = signal(emptyDoc())
export const docError: Signal<string | null> = signal(null)
export const docSyncError: Signal<string | null> = signal(null)
export const readOnlyDoc: Signal<boolean> = signal(false)

let session: DocSession | null = null
let rawText = ''
let flushRevision = 0

function showValue(value: DocValue): void {
  rawText = value.raw
  docError.value = value.error
  docSyncError.value = null
  if (value.parsed) doc.value = value.parsed
}

export function connectDocSession(next: DocSession): void {
  session = next
  flushRevision++
  readOnlyDoc.value = next.readOnly
  subscribeDocSession(next, showValue)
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
  const currentSession = session
  const revision = ++flushRevision
  changeAndFlushDocSession(currentSession, { raw: rawText, parsed: next, error: null }, {
    onSuccess: () => {
      if (session === currentSession && revision === flushRevision) docSyncError.value = null
    },
    onError: error => {
      if (session === currentSession) docSyncError.value = formatDocFlushError(error)
    },
  })
}

export function getRawDocText(): string {
  return rawText
}
