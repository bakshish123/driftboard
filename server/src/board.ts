import {
  Doc,
  MAX_SHAPES,
  toPatches,
  type ClientMessage,
  type Patch,
  type Peer,
  type ServerMessage,
} from '@driftboard/core';
import type { Storage, StoredShape } from './storage.ts';

export interface Connection {
  send(message: ServerMessage): void;
  /** Drops the client after telling it why. */
  refuse(reason: string): void;
}

interface Member {
  peer: Peer;
  connection: Connection;
}

/** One board held in memory while anyone is on it, with every change written behind to storage. */
export class Board {
  private readonly doc = new Doc('$server');
  /** Revision at which each shape last changed, so a returning client gets only what it missed. */
  private readonly changedAt = new Map<string, number>();
  private readonly members = new Map<Connection, Member>();
  private rev = 0;
  private dirty = new Set<string>();
  private waiting: { connection: Connection; n: number }[] = [];
  private flushing: Promise<void> | null = null;

  private constructor(
    readonly id: string,
    private readonly epoch: string,
    private readonly storage: Storage,
    private readonly flushDelay: number,
  ) {}

  static async load(id: string, storage: Storage, flushDelay = 200): Promise<Board> {
    const stored = await storage.load(id);
    const board = new Board(id, stored.epoch, storage, flushDelay);
    for (const { id: shape, registers, rev } of stored.shapes) {
      for (const patch of toPatches(shape, registers)) board.doc.merge(patch);
      board.changedAt.set(shape, rev);
      board.rev = Math.max(board.rev, rev);
    }
    return board;
  }

  get clock(): number {
    return this.doc.clock;
  }

  get memberCount(): number {
    return this.members.size;
  }

  receive(from: Connection, message: ClientMessage): void {
    if (message.t === 'hello') return this.join(from, message);
    const member = this.members.get(from);
    if (!member) return from.refuse('Say hello first');
    if (message.t === 'ops') return this.apply(from, message.n, message.ops);
    member.peer = { ...member.peer, cursor: message.cursor, selection: message.selection };
    this.broadcast({ t: 'peer', peer: member.peer }, from);
  }

  leave(connection: Connection): void {
    const member = this.members.get(connection);
    if (!member) return;
    this.members.delete(connection);
    this.waiting = this.waiting.filter((w) => w.connection !== connection);
    this.broadcast({ t: 'leave', id: member.peer.id });
  }

  /** Resolves when everything received so far is stored. */
  async flush(): Promise<void> {
    while (this.dirty.size || this.waiting.length || this.flushing) {
      this.flushing ??= this.write().finally(() => (this.flushing = null));
      await this.flushing;
    }
  }

  private join(connection: Connection, hello: Extract<ClientMessage, { t: 'hello' }>): void {
    const { client, name, hue, epoch, since } = hello;
    // A reconnect can beat the old socket's timeout. The new one replaces it.
    for (const [other, member] of this.members) {
      if (member.peer.id === client && other !== connection) this.members.delete(other);
    }
    const peer: Peer = { id: client, name, hue, cursor: null, selection: [] };
    const peers = [...this.members.values()].map((m) => m.peer);
    this.members.set(connection, { peer, connection });

    const from = epoch === this.epoch ? since : 0;
    const ops: Patch[] = [];
    for (const [id, rev] of this.changedAt) {
      if (rev > from) ops.push(...toPatches(id, this.doc.registers(id)!));
    }
    connection.send({ t: 'welcome', epoch: this.epoch, rev: this.rev, ops, peers });
    this.broadcast({ t: 'peer', peer }, connection);
  }

  private apply(from: Connection, n: number, ops: Patch[]): void {
    const added = new Set(ops.filter((op) => !this.doc.registers(op.id)).map((op) => op.id)).size;
    if (this.doc.size + added > MAX_SHAPES) return from.refuse(`A board can hold ${MAX_SHAPES} shapes`);

    // Only what changed is passed on. A resend after a dropped ack changes nothing and goes nowhere.
    const effective: Patch[] = [];
    for (const op of ops) {
      const { keys } = this.doc.merge(op);
      if (!keys.length) continue;
      effective.push({ ...op, p: Object.fromEntries(keys.map((k) => [k, op.p[k]])) });
      this.dirty.add(op.id);
    }
    if (effective.length) {
      this.rev++;
      for (const op of effective) this.changedAt.set(op.id, this.rev);
      this.broadcast({ t: 'ops', rev: this.rev, ops: effective }, from);
    }
    this.waiting.push({ connection: from, n });
    setTimeout(() => void this.flush(), this.flushDelay);
  }

  /** Others see an edit immediately; its author gets the ack only once it is stored. */
  private async write(): Promise<void> {
    const { dirty, waiting } = this;
    this.dirty = new Set();
    this.waiting = [];
    const shapes: StoredShape[] = [...dirty].map((id) => ({
      id,
      registers: structuredClone(this.doc.registers(id)!),
      rev: this.changedAt.get(id)!,
    }));
    try {
      if (shapes.length) await this.storage.save(this.id, shapes);
      for (const { connection, n } of waiting) connection.send({ t: 'ack', n });
    } catch (error) {
      console.error(`Saving board ${this.id} failed, will retry`, error);
      for (const id of dirty) this.dirty.add(id);
      this.waiting.unshift(...waiting);
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }

  private broadcast(message: ServerMessage, except?: Connection): void {
    for (const { connection } of this.members.values()) {
      if (connection !== except) connection.send(message);
    }
  }
}

/** Loads boards on first use and lets go of them when the last person leaves. */
export class Boards {
  private readonly open = new Map<string, Promise<Board>>();

  constructor(
    private readonly storage: Storage,
    private readonly flushDelay?: number,
  ) {}

  get(id: string): Promise<Board> {
    let board = this.open.get(id);
    if (!board) {
      board = Board.load(id, this.storage, this.flushDelay);
      this.open.set(id, board);
      board.catch(() => this.open.delete(id));
    }
    return board;
  }

  async release(board: Board): Promise<void> {
    if (board.memberCount) return;
    await board.flush();
    // Someone may have joined while we were saving.
    if (!board.memberCount) this.open.delete(board.id);
  }

  async flushAll(): Promise<void> {
    await Promise.all([...this.open.values()].map(async (b) => (await b).flush()));
  }
}
