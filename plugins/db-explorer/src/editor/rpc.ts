import { parseAppError } from '../shared/protocol.ts'
import type { OnEventFn, RequestFn } from './services.ts'

export class RpcError extends Error {
  readonly code: string

  constructor(code: string, message: string) {
    super(message)
    this.name = 'RpcError'
    this.code = code
  }
}

export function rpcError(error: unknown): RpcError {
  const parsed = parseAppError(error)
  return new RpcError(parsed.code, parsed.message)
}

export const request: RequestFn = async (name, input, options) => {
  try {
    return await orca.plugin.request(name, input, options)
  } catch (error) {
    throw rpcError(error)
  }
}

export const onEvent: OnEventFn = (name, handler) => {
  const subscription = orca.plugin.on(name, handler)
  return () => subscription.dispose()
}
