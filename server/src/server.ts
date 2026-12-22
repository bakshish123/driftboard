import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import { createGzip } from 'node:zlib';
import { BOARD_PATTERN, MAX_MESSAGE_BYTES, parseClientMessage } from '@driftboard/core';
import { WebSocketServer, type WebSocket } from 'ws';
import { Boards, type Board, type Connection } from './board.ts';
import type { Storage } from './storage.ts';

export interface Options {
  storage: Storage;
  /** Folder with the built frontend. */
  staticDir?: string;
  /** Other sites whose pages may connect. The server's own origin always may. */
  allowedOrigins?: string[];
  flushDelay?: number;
  heartbeat?: number;
}

/** Bursts are normal while dragging; a sustained flood is not. */
const RATE = { perSecond: 80, burst: 400 };
const MAX_BUFFERED = 8_000_000;
const MAX_CONNECTIONS = 500;

export function createApp({ storage, staticDir, allowedOrigins = [], flushDelay, heartbeat = 25_000 }: Options) {
  const boards = new Boards(storage, flushDelay);
  const http: Server = createServer((req, res) => {
    const origin = req.headers.origin;
    if (origin && allowedOrigins.includes(origin)) res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const path = new URL(req.url ?? '/', 'http://localhost').pathname;
    if (path === '/healthz') return void res.end('ok');
    if (staticDir && (req.method === 'GET' || req.method === 'HEAD')) return void serveFile(staticDir, path, req, res);
    res.writeHead(404).end();
  });

  const sockets = new WebSocketServer({ noServer: true, maxPayload: MAX_MESSAGE_BYTES });
  http.on('upgrade', (req, socket, head) => {
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nConnection: close\r\n\r\n`);
    const id = /^\/boards\/([^/?]+)$/.exec(req.url ?? '')?.[1];
    if (!id || !BOARD_PATTERN.test(id)) return refuse('404 Not Found');
    // Browsers don't apply the same-origin policy to WebSockets, so check here.
    const { origin, host } = req.headers;
    if (origin && !allowedOrigins.includes(origin) && URL.parse(origin)?.host !== host) return refuse('403 Forbidden');
    if (sockets.clients.size >= MAX_CONNECTIONS) return refuse('503 Service Unavailable');
    sockets.handleUpgrade(req, socket, head, (ws) => void attach(ws, id));
  });

  async function attach(ws: WebSocket, id: string): Promise<void> {
    const connection: Connection = {
      send: (message) => {
        if (ws.readyState !== ws.OPEN) return;
        // Too far behind to catch up. It will reconnect and ask for what it missed.
        if (ws.bufferedAmount > MAX_BUFFERED) return ws.terminate();
        ws.send(JSON.stringify(message));
      },
      refuse: (reason) => {
        connection.send({ t: 'refused', reason });
        ws.close(1008);
      },
    };
    // Messages can arrive while the board loads; keep them in order.
    let board: Board | null = null;
    let early: string[] = [];
    let closed = false;
    let tokens = RATE.burst;
    let refilled = Date.now();
    let alive = true;

    const handle = (raw: string) => {
      const now = Date.now();
      tokens = Math.min(RATE.burst, tokens + ((now - refilled) / 1000) * RATE.perSecond) - 1;
      refilled = now;
      if (tokens < 0) return connection.refuse('Too many messages');
      const message = parseClientMessage(raw, board!.clock);
      if (!message) return connection.refuse('Unreadable message');
      board!.receive(connection, message);
    };

    ws.on('message', (data) => {
      if (board) handle(String(data));
      else if (early.push(String(data)) > 50) ws.terminate();
    });
    ws.on('pong', () => (alive = true));
    ws.on('error', () => ws.terminate());
    // Finds connections that died without saying so, such as a closed laptop lid.
    const timer = setInterval(() => {
      if (!alive) return ws.terminate();
      alive = false;
      ws.ping();
    }, heartbeat);
    ws.on('close', () => {
      closed = true;
      clearInterval(timer);
      if (!board) return;
      board.leave(connection);
      void boards.release(board);
    });

    try {
      const loaded = await boards.get(id);
      if (closed) return void boards.release(loaded);
      board = loaded;
      for (const raw of early) handle(raw);
      early = [];
    } catch (error) {
      console.error(`Loading board ${id} failed`, error);
      ws.close(1011);
    }
  }

  return {
    http,
    async close() {
      for (const ws of sockets.clients) ws.close(1001);
      await boards.flushAll();
      http.closeAllConnections();
      await new Promise((resolve) => http.close(resolve));
      await storage.close();
    },
  };
}

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
};

async function serveFile(root: string, path: string, req: IncomingMessage, res: ServerResponse): Promise<void> {
  let file: string;
  try {
    file = join(root, normalize(decodeURIComponent(path === '/' ? '/index.html' : path)));
    if (!file.startsWith(normalize(root) + sep) || !(await stat(file)).isFile()) throw new Error('not a file');
  } catch {
    res.writeHead(404).end('Not found');
    return;
  }
  const type = TYPES[extname(file)] ?? 'application/octet-stream';
  res.setHeader('Content-Type', type);
  res.setHeader('Cache-Control', path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache');
  if (req.method === 'HEAD') return void res.end();
  const stream = createReadStream(file).on('error', () => res.destroy());
  if (/\bgzip\b/.test(String(req.headers['accept-encoding'])) && !type.startsWith('font/')) {
    res.setHeader('Content-Encoding', 'gzip');
    stream.pipe(createGzip()).pipe(res);
  } else stream.pipe(res);
}
