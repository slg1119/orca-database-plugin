import type { EditorServices } from '../services.ts'
import { request, onEvent } from '../rpc.ts'
import { copyText } from '../clipboard.ts'
import { confirmDialog, toast, withPassword } from '../dialogs/index.ts'

export const services: EditorServices = {
  request,
  onEvent,
  notify: toast,
  confirm: confirmDialog,
  saveAs: options => orca.files
    ? orca.files.saveAs({ suggestedName: options.suggestedName, mimeType: options.mimeType, data: options.data })
    : Promise.resolve({ status: 'cancelled' }),
  withPassword,
  copyText
}
