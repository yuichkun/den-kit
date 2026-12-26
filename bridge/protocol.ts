// Page ↔ bridge WebSocket protocol, for the hosts that run the agent runtime
// behind a local bridge (desktop/ and web/). The request and event types are the
// AI interface's (src/host/ai.ts); this file adds the wire messages. Dependency-free
// and erasable-only, so the Node bridge (type stripping) and the page share it.
import type {
  AISettings,
  AISettingsInfo,
  AccessInfo,
  RuntimeStatus,
  ConversationLine,
  LlmEvent,
  ToolOutput,
} from '../src/host/ai.ts';
import {
  MAX_INSTRUCTIONS,
  MAX_LLM_IMAGES,
  MAX_LLM_TEXT,
  MAX_TOOL_IMAGE,
  MAX_TOOL_TEXT,
} from '../src/host/ai.ts';

export type {
  RuntimeStatus,
  ConversationLine,
  LlmError,
  LlmEvent,
  TokenUsage,
  ToolOutput,
} from '../src/host/ai.ts';
export { MAX_INSTRUCTIONS, MAX_LLM_IMAGES, MAX_LLM_TEXT, MAX_TOOL_IMAGE, MAX_TOOL_TEXT };
/** The bridge's status message. */
export type BridgeStatus = RuntimeStatus;

export const PROTOCOL_VERSION = 10;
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
  | { t: 'telemetry'; record: Record<string, unknown> }
  /**
   * Start an LLM turn; `thread` goes on with an earlier conversation (the runtime keeps it), `instructions`
   * are used for a new one. `context` is den-kit's notes about the moment, sent before the person's
   * `text`; `images` are data: URLs that come with it. One the bridge refuses is answered with a failed
   * `done` (code `refused`).
   */
  | {
      t: 'llm.start';
      id: string;
      text: string;
      context?: string;
      thread?: string;
      instructions: string;
      workspace: boolean;
      newWork?: boolean;
      images?: string[];
    }
  /** Read what was said in a conversation (answered with `conversation`). */
  | { t: 'llm.conversation'; id: string; thread: string }
  /** Add `text` (and pictures) to the running turn of request `target` (answered with `steered` or a failed `done`; refused: code `refused`). */
  | {
      t: 'llm.steer';
      id: string;
      target: string;
      text: string;
      context?: string;
      images?: string[];
    }
  | { t: 'llm.stop'; id: string }
  | { t: 'llm.forget'; thread: string; id?: string }
  | { t: 'tool.result'; id: string; callId: string; output: ToolOutput }
  | { t: 'runtime.restart'; id: string }
  | { t: 'access.get' | 'access.reconnect'; id: string }
  | {
      t: 'access.turnOn' | 'access.cancel' | 'access.use' | 'access.remove' | 'access.openUsage';
      id: string;
      way: string;
    }
  /**
   * The model, effort and speed, where the bridge lets the page choose them (BridgeOptions.settingsControl):
   * answered with `settings`, or an `error` whose ref is `id`.
   */
  | { t: 'settings.get'; id: string }
  | { t: 'settings.save'; id: string; settings: AISettings };

export type ServerMessage =
  /** `running`: this tab's LLM requests the bridge still knows (after a reconnect, others were lost). */
  | { t: 'welcome'; protocol: number; bridge: string; status: BridgeStatus; running?: string[] }
  | { t: 'status'; id?: string; status: BridgeStatus }
  /** `agent`: the sub-agent the event is about (none: the request's own AI). */
  | { t: 'llm.event'; id: string; event: LlmEvent; agent?: string }
  /**
   * Run a kit_* tool for request `id` and answer with `tool.result` (the same callId may arrive again after a
   * reconnect). `agent`: the sub-agent that called it (none: the request's own AI).
   */
  | { t: 'tool.call'; id: string; callId: string; tool: string; args: unknown; agent?: string }
  /** A conversation's lines (null: it could not be read). */
  | { t: 'access'; id: string; info: AccessInfo }
  | { t: 'conversation'; id: string; lines: ConversationLine[] | null }
  | { t: 'forgotten'; id: string }
  /** The AI settings after settings.get or settings.save (null: the AI is off, nothing to choose). */
  | { t: 'settings'; id: string; info: AISettingsInfo | null }
  | { t: 'error'; message: string; ref?: string };

export function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}
const isId = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 128;
/** Pictures sent with a request: absent, or up to MAX_LLM_IMAGES data:image/ URLs of at most MAX_TOOL_IMAGE characters. */
function images(value: unknown): string[] | undefined | null {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > MAX_LLM_IMAGES) return null;
  return value.every(
    v => typeof v === 'string' && v.startsWith('data:image/') && v.length <= MAX_TOOL_IMAGE,
  )
    ? (value as string[])
    : null;
}

/** den-kit's notes that come with a request: absent, or text up to MAX_LLM_TEXT characters. */
const context = (value: unknown) =>
  value === undefined || (typeof value === 'string' && value.length <= MAX_LLM_TEXT);

/** A message the bridge refused; `request`: the id of the request it would have started or added to. */
export interface Refusal {
  error: string;
  request?: string;
}

/** Shape check for messages from the browser (the bridge never trusts the socket). */
export function parseClientMessage(raw: string): ClientMessage | Refusal {
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return { error: 'not JSON' };
  }
  if (!isObject(data) || typeof data.t !== 'string') return { error: 'missing message type' };
  const parsed = parse(data as Record<string, unknown> & { t: string });
  // A refused request is named, so that it ends at once instead of waiting for an answer.
  return 'error' in parsed && (data.t === 'llm.start' || data.t === 'llm.steer') && isId(data.id)
    ? { ...parsed, request: data.id }
    : parsed;
}

function parse(data: Record<string, unknown> & { t: string }): ClientMessage | Refusal {
  switch (data.t) {
    case 'hello':
      return typeof data.protocol === 'number' && typeof data.token === 'string' && isId(data.tab)
        ? { t: 'hello', protocol: data.protocol, token: data.token, tab: data.tab }
        : { error: 'bad hello' };
    case 'status.get':
      return typeof data.id === 'string'
        ? { t: 'status.get', id: data.id }
        : { error: 'status.get needs id' };
    case 'telemetry':
      return isObject(data.record)
        ? { t: 'telemetry', record: data.record }
        : { error: 'bad telemetry' };
    case 'llm.start': {
      if (
        !isId(data.id) ||
        typeof data.text !== 'string' ||
        typeof data.instructions !== 'string' ||
        typeof data.workspace !== 'boolean' ||
        (data.newWork !== undefined && typeof data.newWork !== 'boolean') ||
        (data.newWork && data.thread !== undefined) ||
        (data.thread !== undefined && !isId(data.thread))
      )
        return { error: 'bad llm.start' };
      if (!data.text.trim() || data.text.length > MAX_LLM_TEXT)
        return { error: `llm.start text must be 1–${MAX_LLM_TEXT} characters` };
      if (!context(data.context))
        return { error: `llm.start context must be up to ${MAX_LLM_TEXT} characters` };
      if (data.instructions.length > MAX_INSTRUCTIONS)
        return { error: `llm.start instructions must be up to ${MAX_INSTRUCTIONS} characters` };
      const pictures = images(data.images);
      if (pictures === null)
        return { error: `llm.start images must be up to ${MAX_LLM_IMAGES} data:image/ URLs` };
      return {
        t: 'llm.start',
        id: data.id,
        text: data.text,
        thread: data.thread as string | undefined,
        instructions: data.instructions,
        workspace: data.workspace,
        ...(data.newWork ? { newWork: true } : {}),
        ...(data.context ? { context: data.context as string } : {}),
        ...(pictures?.length ? { images: pictures } : {}),
      };
    }
    case 'llm.conversation':
      return isId(data.id) && isId(data.thread)
        ? { t: 'llm.conversation', id: data.id, thread: data.thread }
        : { error: 'bad llm.conversation' };
    case 'llm.steer': {
      if (
        !isId(data.id) ||
        !isId(data.target) ||
        typeof data.text !== 'string' ||
        !data.text.trim() ||
        data.text.length > MAX_LLM_TEXT
      )
        return { error: 'bad llm.steer' };
      const pictures = images(data.images);
      if (pictures === null)
        return { error: `llm.steer images must be up to ${MAX_LLM_IMAGES} data:image/ URLs` };
      if (!context(data.context))
        return { error: `llm.steer context must be up to ${MAX_LLM_TEXT} characters` };
      return {
        t: 'llm.steer',
        id: data.id,
        target: data.target,
        text: data.text,
        ...(data.context ? { context: data.context as string } : {}),
        ...(pictures?.length ? { images: pictures } : {}),
      };
    }
    case 'llm.stop':
      return isId(data.id) ? { t: 'llm.stop', id: data.id } : { error: 'bad llm.stop' };
    case 'llm.forget':
      if (!isId(data.thread) || (data.id !== undefined && !isId(data.id)))
        return { error: 'bad llm.forget' };
      return { t: 'llm.forget', thread: data.thread, id: data.id };
    case 'tool.result': {
      const o = data.output;
      if (
        !isId(data.id) ||
        !isId(data.callId) ||
        !isObject(o) ||
        typeof o.success !== 'boolean' ||
        typeof o.text !== 'string'
      )
        return { error: 'bad tool.result' };
      if (
        o.imageDataUrl !== undefined &&
        (typeof o.imageDataUrl !== 'string' ||
          !o.imageDataUrl.startsWith('data:image/') ||
          o.imageDataUrl.length > MAX_TOOL_IMAGE)
      )
        return { error: 'bad tool.result image' };
      return {
        t: 'tool.result',
        id: data.id,
        callId: data.callId,
        output:
          o.text.length > MAX_TOOL_TEXT
            ? { success: false, text: 'The tool result is too long to send.' }
            : {
                success: o.success,
                text: o.text,
                imageDataUrl: o.imageDataUrl as string | undefined,
              },
      };
    }
    case 'runtime.restart':
      return isId(data.id) ? { t: data.t, id: data.id } : { error: 'Missing restart ID' };
    case 'access.get':
    case 'access.reconnect':
      return isId(data.id) ? { t: data.t, id: data.id } : { error: 'Missing access request ID' };
    case 'access.turnOn':
    case 'access.cancel':
    case 'access.use':
    case 'access.remove':
    case 'access.openUsage':
      return isId(data.id) && isId(data.way)
        ? { t: data.t, id: data.id, way: data.way }
        : { error: 'Missing access request or way ID' };
    case 'settings.get':
      return isId(data.id) ? { t: 'settings.get', id: data.id } : { error: 'bad settings.get' };
    case 'settings.save': {
      const s = data.settings;
      // The runtime checks choices against the active route’s model list.
      if (
        !isId(data.id) ||
        !isObject(s) ||
        ![s.model, s.effort, s.speed].every(v => typeof v === 'string' && v.length <= 120)
      )
        return { error: 'bad settings.save' };
      return {
        t: 'settings.save',
        id: data.id,
        settings: {
          model: s.model as string,
          effort: s.effort as string,
          speed: s.speed as string,
        },
      };
    }
    default:
      return { error: `unknown message type "${String(data.t)}"` };
  }
}
