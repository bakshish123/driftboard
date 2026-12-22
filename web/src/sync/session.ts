import {
  BOARD_ID,
  Doc,
  MAX_OPS_PER_MESSAGE,
  toPatches,
  type Clock,
  type Patch,
  type Peer,
  type PropKey,
  type ServerMessage,
} from '@driftboard/core';
import { Signal } from '../signal.ts';
import { History, type Edit } from './history.ts';
import { loadBoard, saveBoard } from './persistence.ts';
import { ServerLink } from './serverLink.ts';
import { TabLink } from './tabLink.ts';
import type { Identity } from './identity.ts';

/** Batches edits so a drag is about 25 messages a second, not one per pointer event. */
const SEND_MS = 40;
const SAVE_MS = 300;

export type SyncState =
  | { kind: 'local' }
  | { kind: 'connecting'; unsent: number }
  | { kind: 'offline'; unsent: number }
  | { kind: 'syncing' }
  | { kind: 'synced' };

type Keys = Map<string, Set<PropKey>>;

export interface SessionOptions {
  board: string;
  identity: Identity;
  /** WebSocket address of the server, or null to stay on this device. */
  server: string | null;
  persist?: boolean;
}

/**
 * One open board: the document, undo, and everything that keeps other copies in step.
 *
 * Edits apply locally first and always. What the server hasn't confirmed is tracked as a set
 * of dirty properties, not a queue of operations: if a shape moved 300 times while offline,
 * reconnecting sends one position. Resending is harmless because merging is idempotent.
 */
export class Session {
  readonly doc: Doc;
  readonly history: History;
  readonly peers = new Signal<ReadonlyMap<string, Peer>>(new Map());
  readonly sync = new Signal<SyncState>({ kind: 'local' });
  readonly name = new Signal('');
  readonly undoable = new Signal({ undo: false, redo: false });
  /** Set when the server turned us away, or the browser would not store the board. */
  readonly problem = new Signal<string | null>(null);

  private readonly listeners = new Set<(ids: ReadonlySet<string>) => void>();
  private readonly dirty: Keys = new Map();
  private readonly inFlight = new Map<number, Map<string, Map<PropKey, Clock>>>();
  private readonly forTabs: Keys = new Map();
  private readonly unsaved = new Set<string>();
  private readonly fromServer = new Set<string>();
  private epoch: string | null = null;
  private rev = 0;
  private batch = 0;
  private online = false;
  private linkState: 'connecting' | 'offline' = 'connecting';
  private sendTimer: ReturnType<typeof setTimeout> | undefined;
  private saveTimer: ReturnType<typeof setTimeout> | undefined;
  private readonly link: ServerLink | null = null;
  private readonly tabs: TabLink;
  private presence: Pick<Peer, 'cursor' | 'selection'> = { cursor: null, selection: [] };
  private presenceDirty = false;

  static async open(options: SessionOptions): Promise<Session> {
    const session = new Session(options);
    if (options.persist !== false) await session.restore();
    session.connect();
    return session;
  }

  private constructor(private readonly options: SessionOptions) {
    const { identity, board, server } = options;
    this.doc = new Doc(identity.client);
    this.history = new History(this.doc);
    this.tabs = new TabLink(board, identity, {
      ops: (ops) => this.receive(ops),
      everything: () => this.allPatches(),
      peer: (peer) => this.setPeer(peer),
      leave: (id) => {
        if (!this.fromServer.has(id)) this.removePeer(id);
      },
    });
    if (server) {
      this.link = new ServerLink(`${server}/boards/${board}`, {
        hello: () => ({ t: 'hello', ...identity, epoch: this.epoch, since: this.rev }),
        message: (m) => this.onServer(m),
        down: (state) => this.onDown(state),
      });
    }
    this.updateSync();
  }

  onChange(listener: (ids: ReadonlySet<string>) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  edit(edits: readonly Edit[]): void {
    if (!edits.length) return;
    this.history.record(edits);
    this.apply(edits);
  }

  undo = (): Set<string> => this.step(this.history.undo());
  redo = (): Set<string> => this.step(this.history.redo());

  begin(): void {
    this.history.begin();
  }

  /** Drops the gesture in progress as if it never happened. */
  abort(): Set<string> {
    return this.step(this.history.abort());
  }

  commit(): void {
    this.history.commit();
    this.updateUndoable();
  }

  rename(name: string): void {
    this.apply([{ id: BOARD_ID, p: { text: name.slice(0, 80) } }]);
  }

  setPresence(change: Partial<Pick<Peer, 'cursor' | 'selection'>>): void {
    this.presence = { ...this.presence, ...change };
    this.presenceDirty = true;
    this.scheduleSend();
  }

  /** Saves what's left and disconnects. */
  close(): void {
    clearTimeout(this.sendTimer);
    this.pump();
    this.link?.close();
    this.tabs.close();
    void this.save();
    document.removeEventListener('visibilitychange', this.onHidden);
  }

  private step(edits: Edit[]): Set<string> {
    this.apply(edits);
    return new Set(edits.map((e) => e.id));
  }

  private apply(edits: readonly Edit[]): void {
    const changed = new Set<string>();
    for (const { id, p } of edits) {
      this.doc.write(id, p);
      const keys = Object.keys(p) as PropKey[];
      add(this.forTabs, id, keys);
      if (this.link) add(this.dirty, id, keys);
      changed.add(id);
    }
    this.scheduleSend();
    this.changed(changed);
  }

  private receive(patches: readonly Patch[]): void {
    const changed = new Set<string>();
    for (const patch of patches) if (this.doc.merge(patch).keys.length) changed.add(patch.id);
    if (changed.size) this.changed(changed);
  }

  private changed(ids: ReadonlySet<string>): void {
    for (const id of ids) this.unsaved.add(id);
    this.scheduleSave();
    if (ids.has(BOARD_ID)) this.name.set(String(this.doc.registers(BOARD_ID)?.text?.v ?? ''));
    this.updateUndoable();
    this.updateSync();
    for (const listener of this.listeners) listener(ids);
  }

  private updateUndoable(): void {
    const { canUndo, canRedo } = this.history;
    const now = this.undoable.get();
    if (now.undo !== canUndo || now.redo !== canRedo) this.undoable.set({ undo: canUndo, redo: canRedo });
  }

  // Server

  private connect(): void {
    this.tabs.start();
    this.link?.start();
    document.addEventListener('visibilitychange', this.onHidden);
  }

  /**
   * Hidden tabs get their timers slowed down, and on phones may never run again. This is
   * the last moment that is sure to come, so send and save what's waiting.
   */
  private readonly onHidden = (): void => {
    if (document.visibilityState !== 'hidden') return;
    this.pump();
    void this.save();
  };

  private onServer(message: ServerMessage): void {
    switch (message.t) {
      case 'welcome': {
        this.online = true;
        this.problem.set(null);
        this.receive(message.ops);
        // The server has no memory of this board (it restarted without a database), so give it ours.
        if (this.epoch !== null && this.epoch !== message.epoch) this.markAllDirty();
        this.epoch = message.epoch;
        this.rev = message.rev;
        for (const peer of message.peers) this.addServerPeer(peer);
        this.presenceDirty = true;
        this.pump();
        break;
      }
      case 'ops':
        this.receive(message.ops);
        this.rev = message.rev;
        break;
      case 'ack':
        for (const id of this.inFlight.get(message.n)?.keys() ?? []) this.unsaved.add(id);
        this.inFlight.delete(message.n);
        this.scheduleSave();
        break;
      case 'peer':
        this.addServerPeer(message.peer);
        break;
      case 'leave':
        this.fromServer.delete(message.id);
        this.removePeer(message.id);
        break;
      case 'refused':
        this.problem.set(message.reason);
        break;
    }
    this.updateSync();
  }

  private onDown(state: 'connecting' | 'offline'): void {
    this.online = false;
    this.linkState = state;
    // Whether these arrived is unknown, so they go again.
    for (const shapes of this.inFlight.values()) for (const [id, keys] of shapes) add(this.dirty, id, keys.keys());
    this.inFlight.clear();
    for (const id of this.fromServer) this.removePeer(id);
    this.fromServer.clear();
    this.updateSync();
  }

  private markAllDirty(): void {
    for (const id of this.doc.ids()) add(this.dirty, id, Object.keys(this.doc.registers(id)!) as PropKey[]);
  }

  private scheduleSend(): void {
    this.sendTimer ??= setTimeout(() => this.pump(), SEND_MS);
  }

  private pump(): void {
    clearTimeout(this.sendTimer);
    this.sendTimer = undefined;
    if (this.forTabs.size) {
      this.tabs.send(this.take(this.forTabs, Infinity).patches);
    }
    if (this.presenceDirty) {
      this.presenceDirty = false;
      this.tabs.presence(this.presence);
      if (this.online) this.link!.send({ t: 'presence', ...this.presence });
    }
    if (this.online && this.link) {
      while (this.dirty.size) {
        const { patches, clocks } = this.take(this.dirty, MAX_OPS_PER_MESSAGE);
        const n = ++this.batch;
        this.inFlight.set(n, clocks);
        this.link.send({ t: 'ops', n, ops: patches });
      }
    }
    this.updateSync();
  }

  /** Removes shapes from a dirty set and returns their current values as patches, at most `limit` of them. */
  private take(keys: Keys, limit: number) {
    const patches: Patch[] = [];
    const clocks = new Map<string, Map<PropKey, Clock>>();
    for (const [id, props] of keys) {
      const registers = this.doc.registers(id)!;
      const own = toPatches(id, registers, props);
      if (patches.length && patches.length + own.length > limit) break;
      patches.push(...own);
      clocks.set(id, new Map([...props].map((k) => [k, registers[k]!.c])));
      keys.delete(id);
    }
    return { patches, clocks };
  }

  private updateSync(): void {
    const unsent = this.dirty.size;
    const next: SyncState = !this.link
      ? { kind: 'local' }
      : !this.online
        ? { kind: this.linkState, unsent }
        : unsent || this.inFlight.size
          ? { kind: 'syncing' }
          : { kind: 'synced' };
    const now = this.sync.get();
    if (now.kind !== next.kind || ('unsent' in now && 'unsent' in next && now.unsent !== next.unsent)) this.sync.set(next);
  }

  // Peers

  private addServerPeer(peer: Peer): void {
    this.fromServer.add(peer.id);
    this.setPeer(peer);
  }

  private setPeer(peer: Peer): void {
    if (peer.id !== this.doc.client) this.peers.set(new Map(this.peers.get()).set(peer.id, peer));
  }

  private removePeer(id: string): void {
    const next = new Map(this.peers.get());
    if (next.delete(id)) this.peers.set(next);
  }

  // Storage on this device

  private async restore(): Promise<void> {
    try {
      const { record, shapes } = await loadBoard(this.options.board);
      this.epoch = record?.epoch ?? null;
      this.rev = record?.rev ?? 0;
      for (const { id, registers, pending } of shapes) {
        for (const patch of toPatches(id, registers)) this.doc.merge(patch);
        if (this.link && pending.length) add(this.dirty, id, pending);
      }
      this.name.set(String(this.doc.registers(BOARD_ID)?.text?.v ?? ''));
      this.updateSync();
      this.scheduleSave();
    } catch {
      this.problem.set('This browser won’t store boards, so changes are lost when you close the tab');
    }
  }

  private scheduleSave(): void {
    if (this.options.persist === false) return;
    this.saveTimer ??= setTimeout(this.save, SAVE_MS);
  }

  private readonly save = async (): Promise<void> => {
    clearTimeout(this.saveTimer);
    this.saveTimer = undefined;
    if (this.options.persist === false) return;
    const { board } = this.options;
    const ids = [...this.unsaved];
    this.unsaved.clear();
    const unconfirmed = this.unconfirmed(ids);
    const shapes = ids.map((id) => ({
      board,
      id,
      registers: { ...this.doc.registers(id)! },
      pending: [...(unconfirmed.get(id) ?? [])],
    }));
    const record = { id: board, name: this.name.get(), openedAt: Date.now(), epoch: this.epoch, rev: this.rev };
    try {
      await saveBoard(record, shapes);
    } catch {
      for (const id of ids) this.unsaved.add(id);
      this.problem.set('This browser won’t store boards, so changes are lost when you close the tab');
    }
  };

  /** Without a server every property counts, so a server added later would receive it all. */
  private unconfirmed(ids: string[]): Keys {
    const result: Keys = new Map();
    for (const id of ids) {
      if (!this.link) add(result, id, Object.keys(this.doc.registers(id)!) as PropKey[]);
      const dirty = this.dirty.get(id);
      if (dirty) add(result, id, dirty);
      for (const shapes of this.inFlight.values()) {
        const sent = shapes.get(id);
        if (sent) add(result, id, sent.keys());
      }
    }
    return result;
  }

  private allPatches(): Patch[] {
    return [...this.doc.ids()].flatMap((id) => toPatches(id, this.doc.registers(id)!));
  }
}

function add(target: Keys, id: string, keys: Iterable<PropKey>): void {
  let set = target.get(id);
  if (!set) target.set(id, (set = new Set()));
  for (const key of keys) set.add(key);
}
