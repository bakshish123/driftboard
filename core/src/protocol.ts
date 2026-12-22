import type { Patch } from './doc.ts';
import { isValidProp } from './shape.ts';

export interface Peer {
  id: string;
  name: string;
  /** Hue, 0 to 359. */
  hue: number;
  cursor: readonly [number, number] | null;
  selection: readonly string[];
}

export type ClientMessage =
  /** `since` and `epoch` say what this client already has. An unknown epoch means "send everything". */
  | { t: 'hello'; client: string; name: string; hue: number; epoch: string | null; since: number }
  | { t: 'ops'; n: number; ops: Patch[] }
  | { t: 'presence'; cursor: Peer['cursor']; selection: readonly string[] };

export type ServerMessage =
  /** Everything changed after `since`. A new `epoch` means the server lost its copy and needs the client's. */
  | { t: 'welcome'; epoch: string; rev: number; ops: Patch[]; peers: Peer[] }
  | { t: 'ops'; rev: number; ops: Patch[] }
  /** Batch `n` is stored. Only now may the client forget it. */
  | { t: 'ack'; n: number }
  | { t: 'peer'; peer: Peer }
  | { t: 'leave'; id: string }
  | { t: 'refused'; reason: string };

export const BOARD_PATTERN = /^[A-Za-z0-9_-]{10,40}$/;
const ID_PATTERN = /^[$A-Za-z0-9_-]{1,40}$/;

export const MAX_OPS_PER_MESSAGE = 500;
export const MAX_MESSAGE_BYTES = 1_000_000;
export const MAX_SHAPES = 10_000;
/** How far ahead of the board a client's clock may be. Without this, one client could write a timestamp nobody can beat. */
const MAX_CLOCK_LEAD = 1_000_000;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is string => typeof v === 'string' && ID_PATTERN.test(v);

export function isPatch(v: unknown, clock: number): v is Patch {
  if (!isObject(v) || !isId(v.id) || !Array.isArray(v.c) || v.c.length !== 2 || !isObject(v.p)) return false;
  const [counter, client] = v.c as unknown[];
  if (!Number.isSafeInteger(counter) || (counter as number) < 1 || (counter as number) > clock + MAX_CLOCK_LEAD) return false;
  const props = Object.entries(v.p);
  return isId(client) && props.length > 0 && props.every(([key, value]) => isValidProp(key, value));
}

/** Checks a message from an untrusted client. Returns null when anything is off. */
export function parseClientMessage(raw: string, clock: number): ClientMessage | null {
  let m: unknown;
  try {
    m = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isObject(m)) return null;
  switch (m.t) {
    case 'hello': {
      const { client, name, hue, epoch, since } = m;
      const ok =
        isId(client) &&
        typeof name === 'string' &&
        name.length <= 40 &&
        Number.isInteger(hue) &&
        (hue as number) >= 0 &&
        (hue as number) < 360 &&
        (epoch === null || isId(epoch)) &&
        Number.isSafeInteger(since);
      return ok ? (m as ClientMessage) : null;
    }
    case 'ops': {
      const { n, ops } = m;
      const ok =
        Number.isSafeInteger(n) &&
        Array.isArray(ops) &&
        ops.length <= MAX_OPS_PER_MESSAGE &&
        ops.every((op) => isPatch(op, clock));
      return ok ? (m as ClientMessage) : null;
    }
    case 'presence': {
      const { cursor, selection } = m;
      const ok =
        (cursor === null || (Array.isArray(cursor) && cursor.length === 2 && cursor.every(Number.isFinite))) &&
        Array.isArray(selection) &&
        selection.length <= 200 &&
        selection.every(isId);
      return ok ? (m as ClientMessage) : null;
    }
    default:
      return null;
  }
}
