import { BOARD_PATTERN } from '@driftboard/core';
import { Signal } from '../signal.ts';

/** `stress` opens a generated board with that many shapes. It stays on this device. */
export type Route = { page: 'home' } | { page: 'board'; id: string; sample: boolean } | { page: 'stress'; shapes: number };

export function parseRoute(hash: string): Route {
  const [path = '', query = ''] = hash.replace(/^#\/?/, '').split('?');
  const [kind, value = ''] = path.split('/');
  if (kind === 'b' && BOARD_PATTERN.test(value)) return { page: 'board', id: value, sample: query === 'sample' };
  if (kind === 'stress') return { page: 'stress', shapes: Math.min(10_000, Math.max(1, Number(value) || 5000)) };
  return { page: 'home' };
}

export const route = new Signal<Route>(parseRoute(location.hash));
addEventListener('hashchange', () => route.set(parseRoute(location.hash)));
