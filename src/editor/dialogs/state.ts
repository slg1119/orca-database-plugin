import { signal } from '@preact/signals'
import type { ConfirmFn } from '../services.ts'
import type { PasswordAnswer } from './with-password.ts'

export type DialogState =
  | { kind: 'confirm'; options: Parameters<ConfirmFn>[0]; resolve: (value: boolean) => void }
  | { kind: 'password'; connName: string; reason: 'needs_password' | 'auth_failed'; resolve: (value: PasswordAnswer) => void }
  | null

export type ToastItem = { id: number; message: string; kind: 'info' | 'error' }
export const dialogState = signal<DialogState>(null)
export const toastItems = signal<ToastItem[]>([])
export const passwordCanSave = signal(true)
let nextToastId = 1

export function addToast(message: string, kind: ToastItem['kind'] = 'info'): void {
  const id = nextToastId++
  toastItems.value = [...toastItems.value, { id, message, kind }]
  setTimeout(() => { toastItems.value = toastItems.value.filter(item => item.id !== id) }, 4000)
}
