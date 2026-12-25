// The public AI interface over the host's authenticated editor connection.
import { computed, shallowRef, watch } from 'vue';
import type {
  Absent,
  AI,
  AIAccess,
  AIState,
  RuntimeStatus,
  LlmError,
  LlmInbound,
  ScreenCapture,
} from '../../src/host/index.ts';
import type { ClientMessage, ServerMessage } from '../../bridge/protocol.ts';
import { absent } from '../../src/host/part.ts';
import { BridgeClient } from './bridge-client.ts';

export function unavailable(state: AIState): string {
  if (state.connection === 'connecting') return 'Connecting to AI. Try again in a moment.';
  if (state.connection !== 'online')
    return 'The AI connection was lost. Click the AI status to reconnect, then resend your request.';
  const { runtime } = state;
  if (runtime.state === 'starting') return 'AI is starting. Try again in a moment.';
  if (runtime.state === 'setup') return runtime.fix;
  if (runtime.state === 'error') return [runtime.detail, runtime.fix].filter(Boolean).join(' ');
  return 'AI is unavailable. Check the connection and try again.';
}

export function failure(error?: LlmError) {
  if (error?.code === 'refused' && /^llm\.(start|steer) images/.test(error.message))
    return {
      message: 'The attached images could not be sent.',
      fix: 'Remove some sketches or use smaller images, then send your request again.',
    };
  if (error?.code === 'refused' && /^llm\.(start|steer) (text|context)/.test(error.message))
    return {
      message: 'The request is too long.',
      fix: 'Shorten the request or remove some notes, then send it again.',
    };
  if (
    !error?.fix &&
    /bridge is not connected|connection (?:was lost|ended)/i.test(error?.message ?? '')
  )
    return {
      message: 'The AI connection was lost.',
      fix: 'Click the AI status to reconnect, then resend your request.',
    };
  return { message: error?.message ?? 'The request could not finish.', fix: error?.fix };
}

export function editorAI(
  bridge: BridgeClient,
  capture: ScreenCapture | Absent,
  manage: boolean,
  technical: boolean,
): AI {
  const runtime = shallowRef<RuntimeStatus | { state: 'starting'; restart: string }>({
    state: 'starting',
  });
  function failed(detail: string) {
    runtime.value = { state: 'error', detail, fix: 'Click Reconnect AI to try again.' };
  }
  const listeners = new Set<(message: LlmInbound) => void>();
  const waits = new Map<string, (response: ServerMessage | null) => void>();
  const state = computed<AIState>(() => {
    const connection = bridge.state.value;
    if (connection === 'online') return { connection, runtime: runtime.value };
    if (connection === 'connecting') return { connection };
    return {
      connection: connection === 'refused' ? connection : 'offline',
      detail: technical
        ? bridge.detail.value
        : connection === 'offline'
          ? 'Click to reconnect to AI. If it stays offline, reopen den-kit.'
          : 'Reopen den-kit to reconnect to AI.',
    };
  });
  const closeWaits = () => {
    for (const end of waits.values()) end(null);
  };
  const unwatch = watch(
    bridge.state,
    value => {
      if (value !== 'online') closeWaits();
    },
    { flush: 'sync' },
  );
  const stopStarting = watch(
    () => bridge.online && runtime.value.state === 'starting',
    (waiting, _, cleanup) => {
      if (!waiting) return;
      const timer = setTimeout(() => failed('AI took too long to start.'), 30_000);
      cleanup(() => clearTimeout(timer));
    },
    { immediate: true, flush: 'sync' },
  );
  const off = bridge.subscribe(m => {
    // A restart owns the status until the matching reply. Ignore old replies after a timeout.
    const pending = 'restart' in runtime.value ? runtime.value.restart : undefined;
    if (m.t === 'welcome' || (m.t === 'status' && m.id === pending)) runtime.value = m.status;
    if (m.t === 'welcome' || m.t === 'llm.event' || m.t === 'tool.call') {
      const inbound: LlmInbound =
        m.t === 'welcome' ? { t: 'welcome', running: m.running ?? [] } : m;
      for (const listener of listeners) listener(inbound);
    } else if (m.t === 'error' && m.ref) {
      if (m.ref === pending) failed('AI could not reconnect.');
      else if (waits.has(m.ref)) waits.get(m.ref)!(m);
      else
        for (const listener of listeners) listener({ t: 'error', ref: m.ref, message: m.message });
    } else if ('id' in m && m.id) waits.get(m.id)?.(m);
  });

  function ask(make: (id: string) => ClientMessage): Promise<ServerMessage> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const end = (reply: ServerMessage | null) => {
        clearTimeout(timer);
        waits.delete(id);
        if (!reply || reply.t === 'error')
          reject(Error(reply?.message ?? 'The AI connection ended.'));
        else resolve(reply);
      };
      const timer = setTimeout(() => end(null), 30000);
      waits.set(id, end);
      if (!bridge.post(make(id))) end(null);
    });
  }
  type WayMethod =
    | 'access.turnOn'
    | 'access.use'
    | 'access.remove'
    | 'access.cancel'
    | 'access.openUsage';
  const change = async (t: WayMethod, way: string) => {
    await ask(id => ({ t, way, id }));
  };
  const access: AIAccess | Absent = manage
    ? {
        info: async () => {
          const r = await ask(id => ({ t: 'access.get', id }));
          if (r.t !== 'access') throw Error('Connections unavailable.');
          return r.info;
        },
        turnOn: way => change('access.turnOn', way),
        cancel: way => change('access.cancel', way),
        remove: way => change('access.remove', way),
        use: way => change('access.use', way),
        openUsage: way => change('access.openUsage', way),
        reconnect: async () => {
          await ask(id => ({ t: 'access.reconnect', id }));
        },
      }
    : absent();

  return {
    state,
    access,
    screenCapture: capture,
    start: () => bridge.start(),
    stop: () => {
      off();
      unwatch();
      stopStarting();
      closeWaits();
      bridge.stop();
    },
    restart: () => {
      if (!bridge.online) {
        bridge.retryNow();
        return false;
      }
      if (runtime.value.state === 'starting') return false;
      const id = crypto.randomUUID();
      runtime.value = { state: 'starting', restart: id };
      if (bridge.post({ t: 'runtime.restart', id })) return true;
      failed('AI could not reconnect.');
      return false;
    },
    onLlm: listener => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    llmStart: (id, text, instructions, thread, options) =>
      bridge.post({ t: 'llm.start', id, text, instructions, thread, workspace: false, ...options }),
    llmSteer: (id, target, text, options) =>
      bridge.post({ t: 'llm.steer', id, target, text, ...options }),
    llmStop: id => bridge.post({ t: 'llm.stop', id }),
    llmForget: async thread => {
      const r = await ask(id => ({ t: 'llm.forget', thread, id }));
      if (r.t !== 'forgotten') throw Error('The conversation could not be removed.');
    },
    toolResult: (id, callId, output) => bridge.post({ t: 'tool.result', id, callId, output }),
    conversation: async thread => {
      const r = await ask(id => ({ t: 'llm.conversation', id, thread })).catch(() => null);
      return r?.t === 'conversation' ? r.lines : null;
    },
    telemetry: record => bridge.telemetry(record),
    settings: {
      info: async () => {
        if (!bridge.online) return null;
        const r = await ask(id => ({ t: 'settings.get', id }));
        return r.t === 'settings' ? r.info : null;
      },
      save: async settings => {
        const r = await ask(id => ({ t: 'settings.save', id, settings }));
        if (r.t !== 'settings' || !r.info) throw Error('Choose a connection first.');
        return r.info;
      },
    },
    wording: {
      technical,
      unavailable,
      failure,
      stopped: () => 'Stopped.',
      activity: (_what, detail) => (technical ? (detail ?? null) : null),
      retrying: () => 'Reconnecting…',
    },
  };
}
