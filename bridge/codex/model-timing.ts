// The pinned app-server exports spans after they finish. Use their source clocks and
// native turn IDs so overlapping requests and late batches keep their own timeline.
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { ModelObserver, ModelTiming } from '../ai-timing.ts';

interface Attribute {
  key: string;
  value?: { stringValue?: string };
}
interface Span {
  traceId: string;
  spanId: string;
  parentSpanId: string;
  name: string;
  startTimeUnixNano: string;
  endTimeUnixNano: string;
  attributes?: Attribute[];
  events?: { timeUnixNano: string; attributes?: Attribute[] }[];
}
interface Batch {
  resourceSpans?: { scopeSpans?: { spans?: Span[] }[] }[];
}
const root = 'try_run_sampling_request';
const http = 'responses.stream_request';
const ws = 'responses_websocket.stream_request';
const httpAttempt = 'endpoint_session.stream_encoded_json_with';
const names = new Set([
  root,
  http,
  ws,
  httpAttempt,
  'stream_request',
  'model_client.stream_responses_api',
  'model_client.stream_responses_websocket',
  'receiving_stream',
  'handle_responses',
  'receiving',
]);
const get = (s: { attributes?: Attribute[] }, key: string) =>
  s.attributes?.find(a => a.key === key)?.value?.stringValue;
const millis = (n: string) => Number(n) / 1e6;

function project(s: Span) {
  const attempts = (s.name === httpAttempt || s.name === ws ? (s.events ?? []) : []).flatMap(e => {
    const kind = get(e, 'event.name');
    if (kind !== 'codex.api_request' && kind !== 'codex.websocket_request') return [];
    const end = millis(e.timeUnixNano);
    const duration = Number(get(e, 'duration_ms'));
    const status = Number(get(e, 'http.response.status_code'));
    if (!Number.isFinite(end) || !Number.isFinite(duration) || duration < 0) return [];
    return [
      {
        start: end - duration,
        end,
        ws: kind === 'codex.websocket_request',
        hasHeaders: status >= 100 && status <= 599,
      },
    ];
  });
  return {
    attempts,
    name: s.name,
    id: s.spanId,
    parent: s.parentSpanId,
    start: millis(s.startTimeUnixNano),
    end: millis(s.endTimeUnixNano),
    turn: get(s, 'turn_id'),
    model: get(s, 'model'),
    from: get(s, 'from'),
    tool: get(s, 'tool_name'),
    effort: get(s, 'codex.request.reasoning_effort'),
  };
}
type Node = ReturnType<typeof project>;
type Recording = { write: ModelObserver; sequence: number };

function record(sample: Node, nodes: Node[], recording: Recording) {
  const receives = new Map(nodes.filter(s => s.name === 'receiving').map(s => [s.parent, s.end]));
  const handlers = nodes.filter(s => s.name === 'handle_responses');
  const effort = handlers.find(s => s.effort)?.effort;
  const outputs = handlers
    .filter(
      s => (s.from === 'output_item_added' || s.from === 'output_item_done') && receives.has(s.id),
    )
    .map(s => ({
      at: receives.get(s.id)!,
      tool: s.from === 'output_item_done' ? s.tool : undefined,
    }))
    .sort((a, b) => a.at - b.at);
  const attempts = nodes.flatMap(s => s.attempts).sort((a, b) => a.start - b.start);
  const events = Array.from(receives.values()).sort((a, b) => a - b);
  for (const [i, attempt] of attempts.entries()) {
    const round = ++recording.sequence;
    const mark = (
      event: ModelTiming['event'],
      boundary: ModelTiming['boundary'],
      at: number,
      meta: Partial<ModelTiming> = {},
    ) => recording.write({ round, event, boundary, at, ...meta });
    mark('model.send', 'transport-dispatch', attempt.start, { model: sample.model, effort });
    const next = attempts[i + 1]?.start ?? Infinity;
    const items = outputs.filter(o => o.at >= attempt.start && o.at < next);
    const first = events.find(at => at >= attempt.start && at < next);
    if (first !== undefined) mark('model.firstStreamEvent', 'native-stream-event', first);
    if (!attempt.ws && attempt.hasHeaders) {
      mark('model.headers', 'headers', attempt.end);
      mark('model.firstResponse', 'headers', attempt.end);
    } else if (attempt.ws && items.length) {
      // The WS trace positively identifies output items. Cached handshake metadata
      // and the earlier response.created frame share a native stream event type.
      mark('model.firstResponse', 'output-item', items[0].at);
    }
    if (items.length) mark('model.firstOutput', 'output-item', items[0].at);
    let instruction = 0;
    for (const item of items)
      if (item.tool)
        mark('model.toolReady', 'tool-instruction', item.at, {
          instruction: ++instruction,
          tool: item.tool,
        });
  }
}

export async function openCodexModelTiming() {
  const turns = new Map<string, Recording>();
  const traces = new Map<string, Map<string, Node>>();
  let retained = 0;
  let awaitingChildren = false;
  function drain(final = false) {
    awaitingChildren = false;
    for (const [traceId, spans] of traces) {
      const children = new Map<string, Node[]>();
      for (const s of spans.values()) {
        const group = children.get(s.parent) ?? [];
        group.push(s);
        children.set(s.parent, group);
      }
      for (const s of spans.values()) {
        const recording = s.name === root && s.turn && turns.get(s.turn);
        if (!recording) continue;
        const family = new Set([s]);
        for (const n of family) for (const child of children.get(n.id) ?? []) family.add(child);
        const nodes = Array.from(family);
        // Transport work runs on a separate native task and can arrive in another batch.
        if (!final && !nodes.some(n => n.attempts.length)) {
          awaitingChildren = true;
          continue;
        }
        for (const n of nodes) spans.delete(n.id);
        retained -= nodes.length;
        record(s, nodes, recording);
      }
      if (spans.size === 0) traces.delete(traceId);
    }
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  function schedule() {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      drain();
    }, 250);
  }
  const path = '/' + randomUUID();
  const server = createServer(async (req, res) => {
    if (req.url !== path || req.method !== 'POST' || req.headers.origin) {
      res.writeHead(404).end();
      return;
    }
    try {
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of req) {
        bytes += chunk.length;
        if (bytes > 8 * 1024 * 1024) {
          res.writeHead(413).end();
          return;
        }
        chunks.push(chunk);
      }
      const batch: Batch = JSON.parse(Buffer.concat(chunks).toString());
      let complete = false;
      for (const resource of batch.resourceSpans ?? [])
        for (const scope of resource.scopeSpans ?? [])
          for (const span of scope.spans ?? []) {
            if (!names.has(span.name)) continue;
            const node = project(span);
            if (!Number.isFinite(node.start) || !Number.isFinite(node.end)) continue;
            const spans = traces.get(span.traceId) ?? new Map<string, Node>();
            if (!spans.has(node.id)) retained++;
            spans.set(node.id, node);
            traces.set(span.traceId, spans);
            complete ||= node.name === root;
          }
      if (complete || awaitingChildren) schedule();
      while (retained > 64000) {
        const [id, oldest] = traces.entries().next().value!;
        retained -= oldest.size;
        traces.delete(id);
      }
      res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    } catch {
      if (!res.headersSent) res.writeHead(400).end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  return {
    endpoint: 'http://127.0.0.1:' + (server.address() as AddressInfo).port + path,
    bind(write?: ModelObserver) {
      if (!write) return undefined;
      const recording = { write, sequence: 0 };
      return (id: string) => {
        if (turns.has(id)) return;
        if (turns.size >= 512) turns.delete(turns.keys().next().value!);
        turns.set(id, recording);
        schedule();
      };
    },
    async close() {
      await new Promise<void>(resolve => server.close(() => resolve()));
      clearTimeout(timer);
      drain(true);
      turns.clear();
      traces.clear();
    },
  };
}
export type CodexModelTiming = Awaited<ReturnType<typeof openCodexModelTiming>>;
