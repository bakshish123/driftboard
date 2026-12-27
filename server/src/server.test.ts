import type { AddressInfo } from 'node:net';
import { Doc, type ClientMessage, type Patch, type ServerMessage } from '@driftboard/core';
import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from './server.ts';
import { MemoryStorage, PostgresStorage, type Storage } from './storage.ts';

/** A bare protocol client that queues what it receives. */
class TestClient {
  readonly doc: Doc;
  private readonly inbox: ServerMessage[] = [];
  private wake = () => {};

  private constructor(private readonly ws: WebSocket, private readonly id: string) {
    this.doc = new Doc(id);
    ws.on('message', (data) => {
      this.inbox.push(JSON.parse(String(data)) as ServerMessage);
      this.wake();
    });
  }

  static async connect(port: number, id: string, board = 'test-board-1', headers = {}): Promise<TestClient> {
    const ws = new WebSocket(`ws://localhost:${port}/boards/${board}`, { headers });
    const client = new TestClient(ws, id);
    await new Promise((resolve, reject) => ws.on('open', resolve).on('error', reject));
    return client;
  }

  send(message: ClientMessage): void {
    this.ws.send(JSON.stringify(message));
  }

  raw(text: string): void {
    this.ws.send(text);
  }

  async next<T extends ServerMessage['t']>(type: T): Promise<Extract<ServerMessage, { t: T }>> {
    const deadline = Date.now() + 2000;
    for (;;) {
      const i = this.inbox.findIndex((m) => m.t === type);
      if (i >= 0) return this.inbox.splice(i, 1)[0] as Extract<ServerMessage, { t: T }>;
      if (Date.now() > deadline) throw new Error(`${this.id} never got "${type}"`);
      await new Promise<void>((resolve) => {
        this.wake = resolve;
        setTimeout(resolve, 50);
      });
    }
  }

  has(type: ServerMessage['t']): boolean {
    return this.inbox.some((m) => m.t === type);
  }

  async hello(epoch: string | null = null, since = 0) {
    this.send({ t: 'hello', client: this.id, name: this.id, hue: 0, epoch, since });
    const welcome = await this.next('welcome');
    for (const op of welcome.ops) this.doc.merge(op);
    return welcome;
  }

  edit(n: number, id: string, p: Patch['p']): void {
    this.send({ t: 'ops', n, ops: [this.doc.write(id, p)] });
  }

  close(): Promise<void> {
    return new Promise((resolve) => {
      this.ws.on('close', () => resolve());
      this.ws.close();
    });
  }
}

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function start(storage: Storage, options = {}): Promise<number> {
  const app = createApp({ storage, flushDelay: 5, ...options });
  await new Promise<void>((resolve) => app.http.listen(0, resolve));
  cleanups.push(() => app.close());
  return (app.http.address() as AddressInfo).port;
}

const RECT: Patch['p'] = { type: 'rect', pos: [0, 0], size: [10, 10] };

describe('server', () => {
  it('passes edits and presence between people, and tells others when one leaves', async () => {
    const port = await start(new MemoryStorage());
    const [a, b] = [await TestClient.connect(port, 'ann'), await TestClient.connect(port, 'ben')];
    await a.hello();
    expect((await b.hello()).peers.map((p) => p.id)).toEqual(['ann']);
    expect((await a.next('peer')).peer.id).toBe('ben');

    a.edit(1, 's', RECT);
    expect((await b.next('ops')).ops[0]).toMatchObject({ id: 's', p: RECT });
    expect((await a.next('ack')).n).toBe(1);

    b.send({ t: 'presence', cursor: [3, 4], selection: ['s'] });
    expect((await a.next('peer')).peer).toMatchObject({ id: 'ben', cursor: [3, 4], selection: ['s'] });
    await b.close();
    expect((await a.next('leave')).id).toBe('ben');
  });

  it('sends a returning client only what it missed', async () => {
    const port = await start(new MemoryStorage());
    const [a, b] = [await TestClient.connect(port, 'ann'), await TestClient.connect(port, 'ben')];
    await a.hello();
    a.edit(1, 'old', RECT);
    await a.next('ack');
    const { epoch, rev } = await b.hello();
    await b.close();
    a.edit(2, 'new', RECT);
    await a.next('ack');
    const again = await TestClient.connect(port, 'ben');
    expect((await again.hello(epoch, rev)).ops.map((op) => op.id)).toEqual(['new']);
  });

  it('acknowledges a resent batch without telling everyone again', async () => {
    const port = await start(new MemoryStorage());
    const [a, b] = [await TestClient.connect(port, 'ann'), await TestClient.connect(port, 'ben')];
    await a.hello();
    await b.hello();
    const op = a.doc.write('s', RECT);
    a.send({ t: 'ops', n: 1, ops: [op] });
    await a.next('ack');
    await b.next('ops');
    a.send({ t: 'ops', n: 1, ops: [op] });
    await a.next('ack');
    expect(b.has('ops')).toBe(false);
  });

  it('gives a client with an unknown epoch the whole board', async () => {
    const port = await start(new MemoryStorage());
    const a = await TestClient.connect(port, 'ann');
    await a.hello();
    a.edit(1, 's', RECT);
    await a.next('ack');
    const b = await TestClient.connect(port, 'ben');
    expect((await b.hello('from-before-a-restart', 999)).ops).toHaveLength(1);
  });

  it('keeps boards separate', async () => {
    const port = await start(new MemoryStorage());
    const [a, b] = [await TestClient.connect(port, 'ann'), await TestClient.connect(port, 'ben', 'other-board')];
    await a.hello();
    await b.hello();
    a.edit(1, 's', RECT);
    await a.next('ack');
    expect(b.has('ops')).toBe(false);
  });

  it.each(['not json', '{"t":"ops","n":1,"ops":[{"id":"s","c":[1,"ann"],"p":{"evil":1}}]}'])(
    'drops a client that sends %s',
    async (text) => {
      const port = await start(new MemoryStorage());
      const a = await TestClient.connect(port, 'ann');
      await a.hello();
      a.raw(text);
      expect((await a.next('refused')).reason).toBe('Unreadable message');
    },
  );

  it('drops a client that floods it', async () => {
    const port = await start(new MemoryStorage());
    const a = await TestClient.connect(port, 'ann');
    await a.hello();
    for (let i = 0; i < 500; i++) a.send({ t: 'presence', cursor: [i, 0], selection: [] });
    expect((await a.next('refused')).reason).toBe('Too many messages');
  });

  it('refuses other websites and bad board names', async () => {
    const port = await start(new MemoryStorage(), { allowedOrigins: ['https://pages.example'] });
    await TestClient.connect(port, 'ok', 'test-board-1', { origin: 'https://pages.example' });
    await TestClient.connect(port, 'ok', 'test-board-1', { origin: `http://localhost:${port}` });
    await expect(TestClient.connect(port, 'x', 'test-board-1', { origin: 'https://evil.example' })).rejects.toThrow('403');
    await expect(TestClient.connect(port, 'x', 'a')).rejects.toThrow('404');
  });

  it('accepts its public address when a proxy rewrites the Host header', async () => {
    const port = await start(new MemoryStorage(), { allowedOrigins: ['https://board.example'] });
    const host = 'internal:10000';
    await TestClient.connect(port, 'ok', 'test-board-1', { origin: 'https://board.example', host });
    await expect(TestClient.connect(port, 'x', 'test-board-1', { origin: 'https://evil.example', host })).rejects.toThrow('403');
  });

  it('does not serve files outside the static folder', async () => {
    const port = await start(new MemoryStorage(), { staticDir: import.meta.dirname });
    const status = async (path: string) => (await fetch(`http://localhost:${port}${path}`)).status;
    expect(await status('/server.ts')).toBe(200);
    expect(await status('/..%2f..%2fpackage.json')).toBe(404);
    expect(await status('/%E0%A4%A')).toBe(404);
  });

  it.skipIf(!process.env.TEST_DATABASE_URL)('restores a board from Postgres after a restart', async () => {
    const url = process.env.TEST_DATABASE_URL!;
    const board = `restart-${Date.now()}`;
    const first = createApp({ storage: await PostgresStorage.open(url), flushDelay: 5 });
    await new Promise<void>((resolve) => first.http.listen(0, resolve));
    const a = await TestClient.connect((first.http.address() as AddressInfo).port, 'ann', board);
    const { epoch } = await a.hello();
    a.edit(1, 's', { ...RECT, text: 'it\'s "quoted" \\ ünï 🚢' });
    a.edit(2, 's', { pos: [5, 5] });
    await a.next('ack');
    await first.close();

    const port = await start(await PostgresStorage.open(url));
    const b = await TestClient.connect(port, 'ben', board);
    expect((await b.hello()).epoch).toBe(epoch);
    expect(b.doc.registers('s')).toEqual(a.doc.registers('s'));
  });
});
