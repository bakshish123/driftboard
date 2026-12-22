const DIGITS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/**
 * A string that sorts strictly between `a` and `b` (null means open-ended).
 *
 * Stacking order is stored as one of these per shape. Moving a shape between two others
 * writes a single register instead of renumbering everything above it, so concurrent
 * reorders never conflict with each other.
 *
 * Keys never end in "0": nothing sorts between "x" and "x0", so allowing it would
 * eventually leave no room.
 */
export function between(a: string | null, b: string | null): string {
  const low = a ?? '';
  if (b !== null && low >= b) throw new Error(`Cannot order between "${low}" and "${b}"`);
  const stepped = (b === null && low && step(low, 1)) || (!low && b && step(b, -1));
  if (stepped) return stepped;
  let key = '';
  let bounded = b !== null;
  for (let i = 0; ; i++) {
    const lo = i < low.length ? DIGITS.indexOf(low[i]!) : 0;
    const hi = bounded ? (i < b!.length ? DIGITS.indexOf(b![i]!) : 0) : DIGITS.length;
    if (hi - lo > 1) return key + DIGITS[(lo + hi) >> 1];
    key += DIGITS[lo];
    // Once our prefix is below b's, any continuation is too.
    if (hi !== lo) bounded = false;
  }
}

const WIDTH = 4;

/**
 * Adding at either end is by far the most common case, and halving the remaining space each
 * time would grow the key by a character every six shapes. Counting up or down in the
 * leading four digits instead leaves room for millions.
 */
function step(key: string, by: 1 | -1): string | null {
  let n = 0;
  for (let i = 0; i < WIDTH; i++) n = n * 62 + (i < key.length ? DIGITS.indexOf(key[i]!) : 0);
  n += by;
  if (n % 62 === 0) n += by;
  if (n <= 0 || n >= 62 ** WIDTH) return null;
  let out = '';
  for (let i = 0; i < WIDTH; i++, n = Math.floor(n / 62)) out = DIGITS[n % 62] + out;
  return out;
}

/** Plain comparison: localeCompare would order keys differently per language. */
export const compareKeys = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
