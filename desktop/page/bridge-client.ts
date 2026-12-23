// Keep one editor tab connected to the loopback bridge across socket interruptions.
import { ref } from 'vue';
import { withDeadline } from '../../src/work/deadline.ts';
import {
  CLOSE,
  PROTOCOL_VERSION,
  WS_PATH,
  type ClientMessage,
  type ServerMessage,
} from '../../bridge/protocol.ts';

type BridgeState = 'disabled' | 'connecting' | 'online' | 'offline' | 'refused';

export interface SocketLike {
  readyState: number;
  onopen: ((e: unknown) => void) | null;
  onclose: ((e: { code: number; reason: string }) => void) | null;
  onmessage: ((e: { data: unknown }) => void) | null;
  onerror: ((e: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface BridgeClientOptions {
  /** A per-launch token from the host. A page without one needs a token source to connect. */
  token: string | null;
  url?: string;
  tab?: string;
  createSocket?: (url: string) => SocketLike;
  /** Read an initial token from the page server and refresh it after a bridge restart. */
  fetchToken?: typeof fetchBridgeToken;
  backoff?: { baseMs: number; maxMs: number };
}

const OPEN = 1;

export class BridgeClient {
  readonly state = ref<BridgeState>('disabled');
  readonly detail = ref('');
  private readonly listeners = new Set<(message: ServerMessage) => void>();
  subscribe(listener: (message: ServerMessage) => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  readonly stats = { connects: 0, reconnects: 0, sent: 0 };
  private socket: SocketLike | null = null;
  private token: string | null;
  private stopped = true;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private welcomeTimer?: ReturnType<typeof setTimeout>;
  private readonly url: string;
  private readonly tab: string;
  private readonly createSocket: (url: string) => SocketLike;
  private readonly fetchToken?: typeof fetchBridgeToken;
  private tokenRequest = 0;
  private readonly backoff: { baseMs: number; maxMs: number };
  constructor(options: BridgeClientOptions) {
    this.token = options.token;
    this.url = options.url ?? defaultUrl();
    this.tab = options.tab ?? crypto.randomUUID();
    this.createSocket =
      options.createSocket ?? (url => new WebSocket(url) as unknown as SocketLike);
    this.fetchToken = options.fetchToken;
    this.backoff = options.backoff ?? { baseMs: 500, maxMs: 10000 };
  }

  get online() {
    return this.state.value === 'online';
  }

  start() {
    if (!this.stopped) return;
    if (!this.token && !this.fetchToken) {
      this.state.value = 'disabled';
      this.detail.value =
        'Bridge offline: start the editor with `vp run dev` to enable the bridge.';
      return;
    }
    this.stopped = false;
    this.open();
  }

  stop() {
    this.stopped = true;
    this.tokenRequest++;
    clearTimeout(this.welcomeTimer);
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const s = this.socket;
    this.socket = null;
    if (s) {
      s.onclose = null;
      s.close(1000, 'stopped');
    }
    this.state.value = 'offline';
  }

  telemetry(record: Record<string, unknown>) {
    this.post({ t: 'telemetry', record });
  }

  // ---- connection ------------------------------------------------------------
  private open() {
    if (this.stopped) return;
    if (!this.token) {
      void this.refreshToken();
      return;
    }
    this.state.value = 'connecting';
    let socket: SocketLike;
    try {
      socket = this.createSocket(this.url);
    } catch (error) {
      this.scheduleRetry(`Could not open the bridge socket: ${String(error)}`);
      return;
    }
    this.socket = socket;
    let welcomed = false;
    this.welcomeTimer = setTimeout(() => {
      if (socket !== this.socket || welcomed) return;
      this.socket = null;
      socket.close();
      this.state.value = 'offline';
      this.detail.value = 'Connecting to AI took too long. Click the AI status to try again.';
    }, 30_000);
    socket.onopen = () => {
      if (socket !== this.socket) return;
      socket.send(
        JSON.stringify({
          t: 'hello',
          protocol: PROTOCOL_VERSION,
          token: this.token ?? '',
          tab: this.tab,
        } satisfies ClientMessage),
      );
    };
    socket.onmessage = event => {
      let message: ServerMessage;
      try {
        message = JSON.parse(String(event.data)) as ServerMessage;
      } catch {
        return;
      }
      if (!message || typeof message !== 'object') return;
      if (socket !== this.socket) return;
      if (message.t === 'welcome') {
        clearTimeout(this.welcomeTimer);
        // A listener may immediately stop a turn cancelled while the tab was offline.
        welcomed = true;
        this.attempt = 0;
        this.stats.connects++;
        this.state.value = 'online';
        this.detail.value = '';
      } else if (message.t === 'error') {
        if (!welcomed) this.detail.value = message.message;
        else if (!message.ref) console.warn('[den-kit] Bridge request failed.');
      }
      for (const listener of this.listeners) listener(message);
    };
    socket.onerror = () => {
      /* onclose follows with the reason */
    };
    socket.onclose = event => {
      if (this.socket !== socket) return;
      clearTimeout(this.welcomeTimer);
      this.socket = null;
      if (this.stopped) return;
      if (event.code === CLOSE.replaced) {
        this.refuse('A newer connection took over this tab.');
        return;
      }
      if (event.code === CLOSE.badOrigin) {
        this.refuse(
          'bridge refused this page (origin). Open the editor at the address `vp run dev` prints.',
        );
        return;
      }
      if (event.code === CLOSE.protocol) {
        this.refuse(
          `bridge speaks a different protocol${this.detail.value ? ` (${this.detail.value})` : ''}. Reload the page; if it persists, restart \`vp run dev\`.`,
        );
        return;
      }
      if (event.code === CLOSE.badToken) {
        void this.refreshToken();
        return;
      }
      this.scheduleRetry(
        welcomed
          ? 'bridge disconnected; reconnecting…'
          : 'Bridge offline: the bridge is not running (start the editor with `vp run dev`).',
      );
    };
  }

  private async refreshToken() {
    const request = ++this.tokenRequest;
    this.state.value = 'connecting';
    const fresh = await withDeadline(10_000, this.fetchToken ?? fetchBridgeToken).catch(() => null);
    if (this.stopped || request !== this.tokenRequest) return;
    if (fresh && fresh !== this.token) {
      this.token = fresh;
      this.open();
      return;
    }
    if (!this.token) {
      this.state.value = 'offline';
      this.detail.value = 'Could not connect to AI. Click the AI status to try again.';
      return;
    }
    this.refuse('bridge rejected this page’s token. Reload the page.');
  }

  private refuse(message: string) {
    this.state.value = 'refused';
    this.detail.value = message;
  }

  private scheduleRetry(message: string, delay?: number) {
    this.state.value = 'offline';
    this.detail.value = message;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const wait =
      delay ??
      Math.min(this.backoff.maxMs, this.backoff.baseMs * 2 ** this.attempt) *
        (0.75 + Math.random() * 0.5);
    this.attempt = Math.min(this.attempt + 1, 16);
    if (this.attempt > 1) this.stats.reconnects++;
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.open();
    }, wait);
  }

  /** Reconnect now (e.g. after the user restarted dev). */
  retryNow() {
    if (this.state.value === 'online' || this.state.value === 'connecting' || this.stopped) return;
    this.attempt = 0;
    this.scheduleRetry(this.detail.value, 0);
  }

  post(message: ClientMessage): boolean {
    const s = this.socket;
    if (!s || s.readyState !== OPEN || this.state.value !== 'online') return false;
    try {
      s.send(JSON.stringify(message));
      this.stats.sent++;
      return true;
    } catch {
      return false;
    }
  }
}

function defaultUrl() {
  if (typeof location === 'undefined') return `ws://127.0.0.1:5180${WS_PATH}`;
  return `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}${WS_PATH}`;
}

/** The bridge's token, read with fetch() from the page's own server, which gives it to nothing else (bridge/server.ts). */
export async function fetchBridgeToken(signal?: AbortSignal): Promise<string | null> {
  const res = await fetch('/__kit/token', { cache: 'no-store', signal });
  if (!res.ok) return null;
  const data = (await res.json()) as { token?: unknown };
  return typeof data.token === 'string' ? data.token : null;
}
