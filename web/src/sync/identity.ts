export interface Identity {
  /** Unique per tab, because each tab writes with its own clock. */
  client: string;
  name: string;
  hue: number;
}

const NAMES = ['Heron', 'Otter', 'Puffin', 'Tern', 'Marlin', 'Osprey', 'Dolphin', 'Plover', 'Skua', 'Manta', 'Gannet', 'Seal'];
const KEY = 'driftboard-name';

export function randomId(length = 12): string {
  const alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
  // 248 is the largest multiple of 62 below 256; skipping the rest keeps every letter equally likely.
  let id = '';
  while (id.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(length))) {
      if (byte < 248 && id.length < length) id += alphabet[byte % 62];
    }
  }
  return id;
}

export function createIdentity(): Identity {
  let name = '';
  try {
    name = localStorage.getItem(KEY) ?? '';
    if (!name) {
      name = NAMES[Math.floor(Math.random() * NAMES.length)]!;
      localStorage.setItem(KEY, name);
    }
  } catch {
    name ||= NAMES[0]!;
  }
  return { client: randomId(), name, hue: Math.floor(Math.random() * 360) };
}
