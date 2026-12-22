import type { Patch, Peer } from '@driftboard/core';
import type { Identity } from './identity.ts';

type Message =
  | { t: 'hi' }
  | { t: 'ops'; ops: Patch[] }
  | { t: 'peer'; peer: Peer }
  | { t: 'leave'; id: string };

interface Handlers {
  ops(ops: Patch[]): void;
  /** The whole board, for a tab that just opened. */
  everything(): Patch[];
  peer(peer: Peer): void;
  leave(id: string): void;
}

/** Syncs tabs of the same browser directly, so a board is shared between them even with no server. */
export class TabLink {
  private readonly channel: BroadcastChannel | null;
  private peer: Peer;

  constructor(
    board: string,
    identity: Identity,
    private readonly handlers: Handlers,
  ) {
    this.channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(`driftboard:${board}`) : null;
    this.peer = { id: identity.client, name: identity.name, hue: identity.hue, cursor: null, selection: [] };
  }

  start(): void {
    if (!this.channel) return;
    this.channel.onmessage = ({ data }: MessageEvent<Message>) => {
      if (data.t === 'hi') {
        this.post({ t: 'ops', ops: this.handlers.everything() });
        this.post({ t: 'peer', peer: this.peer });
      } else if (data.t === 'ops') this.handlers.ops(data.ops);
      else if (data.t === 'peer') this.handlers.peer(data.peer);
      else this.handlers.leave(data.id);
    };
    this.post({ t: 'hi' });
    this.post({ t: 'peer', peer: this.peer });
    // Both sides send what they have, so it doesn't matter which tab was ahead.
    this.post({ t: 'ops', ops: this.handlers.everything() });
    addEventListener('pagehide', this.leave);
  }

  send(ops: Patch[]): void {
    this.post({ t: 'ops', ops });
  }

  presence(change: Pick<Peer, 'cursor' | 'selection'>): void {
    this.peer = { ...this.peer, ...change };
    this.post({ t: 'peer', peer: this.peer });
  }

  close(): void {
    this.leave();
    removeEventListener('pagehide', this.leave);
    this.channel?.close();
  }

  private readonly leave = (): void => this.post({ t: 'leave', id: this.peer.id });

  private post(message: Message): void {
    this.channel?.postMessage(message);
  }
}
