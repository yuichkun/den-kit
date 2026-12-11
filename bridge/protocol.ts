// Wire messages shared by the loopback bridge and the page.
export const PROTOCOL_VERSION = 7;
export const WS_PATH = '/__kit/ws';
export const MAX_FRAME_BYTES = 8 * 1024 * 1024;

/** Close codes the bridge uses to explain a refusal. */
export const CLOSE = {
  badToken: 4401,
  badOrigin: 4403,
  protocol: 4409,
  helloTimeout: 4408,
  replaced: 4410,
} as const;

// ---- Messages ------------------------------------------------------------------
export type ClientMessage =
  | { t: 'hello'; protocol: number; token: string; tab: string }
  | { t: 'status.get'; id: string }
  | { t: 'telemetry'; record: Record<string, unknown> };
export type ServerMessage =
  | { t: 'welcome'; protocol: number; bridge: string }
  | { t: 'status'; id: string; bridge: string }
  | { t: 'error'; message: string };

export function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
/** Shape check for messages from the browser (the bridge never trusts the socket). */
export function parseClientMessage(raw: string): ClientMessage | { error: string } {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { error: 'not JSON' };
  }
  if (!isObject(data) || typeof data.t !== 'string') return { error: 'missing message type' };
  switch (data.t) {
    case 'hello':
      return typeof data.protocol === 'number' &&
        typeof data.token === 'string' &&
        typeof data.tab === 'string'
        ? { t: 'hello', protocol: data.protocol, token: data.token, tab: data.tab.slice(0, 64) }
        : { error: 'bad hello' };
    case 'status.get':
      return typeof data.id === 'string'
        ? { t: 'status.get', id: data.id }
        : { error: 'status.get needs id' };
    case 'telemetry':
      return isObject(data.record)
        ? { t: 'telemetry', record: data.record }
        : { error: 'bad telemetry' };
    default:
      return { error: `unknown message type "${String(data.t)}"` };
  }
}
