import { types } from 'pg'
import type { RawValue } from '../../../shared/model.ts'

/** Only lossless primitive types are parsed; all other OIDs retain the server's text. */
export function textParser(oid: number): (value: string) => RawValue {
  switch (oid) {
    case 16: return value => value === 't'
    case 17: return value => new Uint8Array(types.getTypeParser(17, 'text')(value) as Buffer)
    case 21:
    case 23:
    case 700:
    case 701: return Number
    default: return value => value
  }
}
