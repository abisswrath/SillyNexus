import { fail, isObj, type Obj } from './common.ts';

export const MAX_ARGS_BYTES = 16 * 1024;
export const MAX_RECEIPTS = 64;

/** Oversized history cannot be made safe to reload by forgetting some of the recorded actions. */
export class MechanicsHistoryError extends Error {}
export class ReceiptLimitError extends MechanicsHistoryError {
  constructor() { super(`A turn version cannot contain more than ${MAX_RECEIPTS} mechanics receipts, including extensions.`); }
}

/** JSON canon for a version-scoped operation, independent of the provider's id and the reason given. */
export function operationKey(name: string, args: Obj): string {
  function canon(v: unknown, depth: number): unknown {
    if (depth > 8) fail('invalid_arguments', 'Arguments are nested too deeply');
    if (Array.isArray(v)) return v.map((x) => canon(x, depth + 1));
    // Preserve the original key byte-for-byte for the first occurrence and old saves.
    if (isObj(v)) return Object.fromEntries(Object.keys(v).filter((k) => depth !== 0
      || (k !== 'repeat' && k !== 'reason' && !(k === 'actionOrdinal' && v[k] === 1)))
      .sort().map((k) => [k, canon(v[k], depth + 1)]));
    return typeof v === 'string' ? v.trim() : v;
  }
  return `${name}\n${JSON.stringify(canon(args, 0))}`;
}
