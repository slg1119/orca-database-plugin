// Worker entry (spec §3, §6). Orca calls the default export once when the worker starts.
// Each handler group lives in ./handlers/ and registers itself here.
import type { OrcaWorkerApi } from 'orca/worker'
import '../shared/protocol.ts'

export const VERSION = '0.1.0'

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('app.ping', () => ({ ok: true as const, version: VERSION }))
}
