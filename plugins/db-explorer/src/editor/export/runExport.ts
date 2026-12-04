import type { EditorServices, RequestInput } from '../services.ts'
import type { ExportFormat } from '../../shared/protocol.ts'

export type ExportSaveState = { state: 'saved' | 'cancelled'; rows: number; truncated: boolean }
export type ExportReadyState = {
  state: 'ready'
  rows: number
  truncated: boolean
  save(): Promise<ExportSaveState>
}
export type ExportRun = ExportSaveState | ExportReadyState

const mimeTypes: Record<ExportFormat, string> = {
  csv: 'text/csv;charset=utf-8',
  json: 'application/json;charset=utf-8',
  sql: 'application/sql;charset=utf-8',
  markdown: 'text/markdown;charset=utf-8'
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== 'object') return undefined
  const code = (error as { code?: unknown }).code
  return typeof code === 'string' ? code : undefined
}

export async function runExport(
  services: EditorServices,
  input: RequestInput<'export.start'>,
  suggestedName: string
): Promise<ExportRun> {
  const started = await services.request('export.start', input)
  const chunks: string[] = []
  for (let index = 0; index < started.chunks; index++) {
    const chunk = await services.request('export.chunk', { exportId: started.exportId, index })
    chunks.push(chunk.data)
  }
  const data = chunks.join('')
  const metadata = { rows: started.rows, truncated: started.truncated }
  const save = async (): Promise<ExportSaveState> => {
    const result = await services.saveAs({ suggestedName, mimeType: mimeTypes[input.format], data })
    return { ...metadata, state: result.status }
  }
  try {
    return await save()
  } catch (error) {
    if (errorCode(error) !== 'not_permitted') throw error
    return { state: 'ready', ...metadata, save }
  }
}
