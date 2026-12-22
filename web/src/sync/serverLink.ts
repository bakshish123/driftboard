import type { ClientMessage, ServerMessage } from '@driftboard/core';

interface Handlers {
  hello(): ClientMessage;
  message(message: ServerMessage): void;
  down(state: 'connecting' | 'offline'): void;
}

const FIRST_RETRY = 500;
const LAST_RETRY = 15_000;

/** A WebSocket that comes back by itself: exponential backoff with jitter, and at once when the network returns. */
export class ServerLink {
  private socket: WebSocket | null = null;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private closed = false;

  constructor(
    private readonly url: string,
    private readonly handlers: Handlers,
  ) {}

  start(): void {
    addEventListener('online', this.connect);
    addEventListener('offline', this.onOffline);
    this.connect();
  }

  send(message: ClientMessage): void {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(message));
  }

  close(): void {
    this.closed = true;
    clearTimeout(this.retry);
    removeEventListener('online', this.connect);
    removeEventListener('offline', this.onOffline);
    this.socket?.close();
  }

  private readonly connect = (): void => {
    clearTimeout(this.retry);
    if (this.closed || this.socket) return;
    if (!navigator.onLine) return this.handlers.down('offline');
    this.handlers.down('connecting');
    const socket = new WebSocket(this.url);
    this.socket = socket;
    socket.onopen = () => this.send(this.handlers.hello());
    socket.onmessage = ({ data }) => {
      const message = JSON.parse(String(data)) as ServerMessage;
      if (message.t === 'welcome') this.failures = 0;
      // Whatever we did to be refused, doing it again right away won't help.
      if (message.t === 'refused') this.failures = 10;
      if (this.socket === socket) this.handlers.message(message);
    };
    socket.onclose = () => {
      if (this.socket === socket) this.drop();
    };
  };

  private readonly onOffline = (): void => {
    // Browsers can take minutes to notice a dead socket; the offline event is immediate.
    const socket = this.socket;
    this.drop();
    socket?.close();
  };

  private drop(): void {
    this.socket = null;
    if (this.closed) return;
    this.handlers.down(navigator.onLine ? 'connecting' : 'offline');
    const wait = Math.min(LAST_RETRY, FIRST_RETRY * 2 ** this.failures++);
    // Jitter spreads out the reconnects after a server restart.
    this.retry = setTimeout(this.connect, wait * (0.5 + Math.random() / 2));
  }
}
