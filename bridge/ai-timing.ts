// Opt-in JSONL diagnostics for the local desktop. No message bodies or runtime identifiers go on disk.
import { createWriteStream, mkdirSync, type WriteStream } from 'node:fs';
import { join } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { APPLY_OPS, KIT_TOOL_NAMES } from '../src/ai/llm-spec.ts';
import { editFailure } from '../src/ai/edit-diagnostics.ts';
import { recordedRefusal, type EditRefusal } from './edit-refusal.ts';
import type { ClientMessage, ServerMessage } from './protocol.ts';

const toolOutcomes = [
  'invalid_arguments',
  'tool_unavailable',
  'blocked',
  'host_rejected',
  'editor_rejected',
  'editor_success',
  'editor_timeout',
  'interrupted',
  'tool_error',
  'tool_success',
] as const;
export type ToolOutcome = (typeof toolOutcomes)[number];

export interface ModelTiming {
  round: number;
  at: number;
  event:
    | 'model.send'
    | 'model.headers'
    | 'model.firstResponse'
    | 'model.firstStreamEvent'
    | 'model.firstOutput'
    | 'model.toolReady'
    | 'model.toolOutcome';
  boundary:
    | 'fetch'
    | 'transport-dispatch'
    | 'headers'
    | 'stream-event'
    | 'native-stream-event'
    | 'output-item'
    | 'tool-instruction'
    | 'tool-result';
  model?: string;
  effort?: string;
  tool?: string;
  instruction?: number;
  outcome?: ToolOutcome;
  refusal?: EditRefusal;
}
export type ModelObserver = (mark: ModelTiming) => void;

interface ToolTime {
  number: number;
  name: string;
  start: number;
  lane: string;
  ops?: string[];
  failure?: ReturnType<typeof editFailure>;
}

// Keep the model's order before shorthands expand into multiple editor operations.
function operationNames(args: unknown): string[] {
  const ops = (args as { ops?: unknown } | null)?.ops;
  return Array.isArray(ops)
    ? ops.map(item => (APPLY_OPS.includes(item?.op) ? item.op : 'other'))
    : [];
}

function editorRefusal(ops: string[], failure?: ToolTime['failure']) {
  const { stage = 'other', code = 'other', at } = failure ?? {};
  return {
    stage,
    code,
    count: ops.length,
    ...(at !== undefined && at < ops.length && { index: at + 1, op: ops[at] }),
  };
}

interface RequestTime {
  number: number;
  origin: number;
  first: Map<string, number>;
  tools: Map<string, ToolTime>;
  calls: number;
  failures: number;
  hostRejected: number;
  retries: number;
  occupiedFrom: number;
  occupiedMs: number;
  toolMs: Map<string, number>;
  waiting: Map<string, { at: number; call: number }>;
  lastToolEnd?: number;
  phases: Map<string, number>;
}
const rendererEvents = new Set([
  'dispatch',
  'validation',
  'compile',
  'plugin.check',
  'finish.check',
  'edit.applied',
  'frame.node',
  'frame.control',
  'frame.feedback',
  'frame.complete',
  'frame.progress',
  'frame.text',
  'complete',
  'summary',
]);
const ms = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;
const now = () => performance.timeOrigin + performance.now();

export class AiTimingLog {
  private requests = new Map<string, RequestTime>();
  private serial = 0;
  private readonly file: WriteStream;
  private constructor(file: WriteStream) {
    this.file = file;
  }

  static open(directory: string, variant: string, base?: string) {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const path = join(
      directory,
      variant +
        '-' +
        new Date().toISOString().replaceAll(':', '-') +
        '-' +
        randomUUID().slice(0, 8) +
        '.jsonl',
    );
    const file = createWriteStream(path, { flags: 'wx', mode: 0o600 });
    file.on('error', error => console.error('AI timing log write failed:', error.message));
    file.once('open', () => console.info('AI timing log:', path));
    const revision = process.env.KIT_AI_TIMING_REVISION ?? '';
    file.write(
      JSON.stringify({
        schema: 5,
        variant,
        base: base ?? null,
        build: /^[0-9a-f]{40}$/.test(revision) ? revision : null,
        unit: 'ms',
        startedAt: new Date().toISOString(),
      }) + '\n',
    );
    return new AiTimingLog(file);
  }

  private row(
    r: Pick<RequestTime, 'number'>,
    event: string,
    at: number,
    fields: Record<string, unknown> = {},
  ) {
    if (!this.file.destroyed)
      this.file.write(JSON.stringify({ request: r.number, event, ms: at, ...fields }) + '\n');
  }

  // Native traces may arrive after the UI summary. Capture only the recording coordinates.
  modelObserver(id: string): ModelObserver | undefined {
    const request = this.requests.get(id);
    if (!request) return;
    const { number, origin } = request;
    return mark => {
      if (!Number.isSafeInteger(mark.round) || mark.round < 1 || !ms(mark.at)) return;
      const tool = mark.tool?.split('__').at(-1);
      const rejected =
        mark.event === 'model.toolOutcome' &&
        tool === 'kit_apply_ops' &&
        mark.outcome === 'host_rejected';
      if (rejected) {
        const active = this.requests.get(id);
        if (active?.number === number) active.hostRejected++;
      }
      this.row({ number }, mark.event, Math.max(0, Math.round(mark.at - origin)), {
        round: mark.round,
        boundary: mark.boundary,
        ...(mark.model && {
          modelKey: createHash('sha256').update(mark.model).digest('hex').slice(0, 16),
        }),
        ...(mark.effort !== undefined && {
          effort: ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(mark.effort)
            ? mark.effort
            : 'default',
        }),
        ...(mark.instruction !== undefined && {
          instruction: mark.instruction,
          tool: tool && KIT_TOOL_NAMES.has(tool) ? tool : 'other',
        }),
        ...(mark.outcome && toolOutcomes.includes(mark.outcome) && { outcome: mark.outcome }),
        ...(rejected && mark.refusal && { refusal: recordedRefusal(mark.refusal) }),
      });
    };
  }

  renderer(m: Record<string, unknown>) {
    if (typeof m.id !== 'string' || typeof m.event !== 'string' || !ms(m.ms)) return;
    if (m.event === 'submit') {
      if (!ms(m.originMs) || Math.abs(now() - m.originMs) > 86_400_000 || this.requests.has(m.id))
        return;
      if (this.requests.size >= 128) this.requests.delete(this.requests.keys().next().value!);
      const r: RequestTime = {
        number: ++this.serial,
        origin: m.originMs,
        first: new Map(),
        tools: new Map(),
        calls: 0,
        failures: 0,
        hostRejected: 0,
        retries: 0,
        occupiedFrom: 0,
        occupiedMs: 0,
        toolMs: new Map(),
        waiting: new Map(),
        phases: new Map(),
      };
      this.requests.set(m.id, r);
      this.row(r, 'submit', 0, {
        at: new Date(m.originMs).toISOString(),
        view: m.view === 'patch' || m.view === 'plugin' ? m.view : 'other',
      });
      return;
    }
    const r = this.requests.get(m.id);
    if (!r) return;
    if (m.event === 'edit.rejected') {
      const tool = typeof m.callId === 'string' && r.tools.get(m.callId);
      if (tool && tool.ops) tool.failure ??= editFailure(m.stage, m.code, m.at);
      return;
    }
    if (!rendererEvents.has(m.event)) return;
    if (m.event === 'summary') {
      const totalMs = r.first.get('complete') ?? m.ms;
      const occupiedMs = r.occupiedMs + (r.tools.size ? Math.max(0, totalMs - r.occupiedFrom) : 0);
      this.row(r, 'summary', m.ms, {
        totalMs,
        dispatchMs: r.first.get('dispatch') ?? null,
        hostReceivedMs: r.first.get('host.received') ?? null,
        firstRuntimeEventMs: r.first.get('runtime.first') ?? null,
        firstRuntimeTextMs: r.first.get('runtime.text') ?? null,
        afterLastToolMs: r.lastToolEnd === undefined ? null : Math.max(0, totalMs - r.lastToolEnd),
        phaseMs: Object.fromEntries(r.phases),
        firstFeedbackMs: r.first.get('frame.feedback') ?? null,
        completionFrameMs: r.first.get('frame.complete') ?? null,
        firstProgressMs: r.first.get('frame.progress') ?? null,
        firstTextMs: r.first.get('frame.text') ?? null,
        firstNodeMs: r.first.get('frame.node') ?? null,
        firstControlMs: r.first.get('frame.control') ?? null,
        toolCalls: r.calls,
        toolFailures: r.failures,
        hostRejected: r.hostRejected,
        runtimeRetries: r.retries,
        toolMs: Object.fromEntries(r.toolMs),
        toolOccupiedMs: occupiedMs,
        outsideToolsMs: Math.max(0, totalMs - occupiedMs),
        unfinishedTools: r.tools.size,
      });
      this.requests.delete(m.id);
      return;
    }
    if (!r.first.has(m.event)) r.first.set(m.event, m.ms);
    if (ms(m.durationMs)) r.phases.set(m.event, (r.phases.get(m.event) ?? 0) + m.durationMs);
    this.row(r, m.event, m.ms, {
      ...(ms(m.durationMs) && { durationMs: m.durationMs }),
      ...(typeof m.status === 'string' &&
        ['applied', 'reply', 'stopped', 'failed'].includes(m.status) && { status: m.status }),
    });
  }

  received(m: ClientMessage) {
    if (m.t !== 'llm.start' && m.t !== 'tool.result') return;
    const r = this.requests.get(m.id);
    if (!r) return;
    const at = Math.max(0, Math.round(now() - r.origin));
    if (m.t === 'llm.start') {
      r.first.set('host.received', at);
      this.row(r, 'host.received', at);
      return;
    }
    const t = r.tools.get(m.callId);
    if (!t) return;
    r.tools.delete(m.callId);
    if (!r.tools.size) r.occupiedMs += at - r.occupiedFrom;
    const durationMs = at - t.start;
    r.toolMs.set(t.name, (r.toolMs.get(t.name) ?? 0) + durationMs);
    if (!m.output.success) r.failures++;
    r.lastToolEnd = at;
    r.waiting.set(t.lane, { at, call: t.number });
    this.row(r, 'tool.result', at, {
      call: t.number,
      tool: t.name,
      durationMs,
      ok: m.output.success,
      ...(!m.output.success && t.ops && { refusal: editorRefusal(t.ops, t.failure) }),
    });
  }

  sent(m: ServerMessage) {
    if (m.t !== 'tool.call' && m.t !== 'llm.event') return;
    const r = this.requests.get(m.id);
    if (!r) return;
    const at = Math.max(0, Math.round(now() - r.origin));
    const lane = m.agent ?? '';
    if (!r.first.has('runtime.first')) {
      r.first.set('runtime.first', at);
      this.row(r, 'runtime.first', at);
    }
    const next = r.waiting.get(lane);
    if (
      next !== undefined &&
      (m.t === 'tool.call' || ['delta', 'message', 'done'].includes(m.event.kind))
    ) {
      this.row(r, 'runtime.afterTool', at, {
        afterCall: next.call,
        next: m.t === 'tool.call' ? 'tool.call' : m.event.kind,
        durationMs: at - next.at,
      });
      r.waiting.delete(lane);
    }
    if (m.t === 'tool.call') {
      if (r.tools.has(m.callId)) return;
      const t = {
        number: ++r.calls,
        name: KIT_TOOL_NAMES.has(m.tool) ? m.tool : 'other',
        start: at,
        lane,
        ops: m.tool === 'kit_apply_ops' ? operationNames(m.args) : undefined,
      };
      if (!r.tools.size) r.occupiedFrom = at;
      r.tools.set(m.callId, t);
      this.row(r, 'tool.call', at, { call: t.number, tool: t.name, opCount: t.ops?.length });
    } else if (m.event.kind === 'retrying') {
      r.retries++;
      this.row(r, 'runtime.retry', at);
    } else if (m.event.kind === 'started' || m.event.kind === 'done') {
      this.row(r, 'runtime.' + m.event.kind, at, { subagent: !!m.agent });
    } else if (
      (m.event.kind === 'delta' || m.event.kind === 'message') &&
      !r.first.has('runtime.text')
    ) {
      r.first.set('runtime.text', at);
      this.row(r, 'runtime.text', at, { subagent: !!m.agent });
    }
  }

  close() {
    return new Promise<void>(resolve => {
      if (this.file.closed) return resolve();
      this.file.once('close', resolve);
      this.file.end();
    });
  }
}
