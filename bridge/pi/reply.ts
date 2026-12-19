import type { EntryRecord, UsageState } from '@earendil-works/pi-durable';
import type { TurnSink } from '../runtime.ts';

export function textOf(record: EntryRecord | undefined) {
  const content = record?.model?.[0]?.content;
  return typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? content.flatMap(x => (x.type === 'text' ? [x.text] : [])).join('')
      : '';
}

const totalOf = (usage: Readonly<UsageState> | undefined) => {
  const total = { input: 0, cached: 0, output: 0, reasoning: 0, total: 0 };
  for (const u of Object.values(usage?.models ?? {})) {
    total.input += u.input;
    total.cached += u.cacheRead;
    total.output += u.output;
    total.reasoning += u.reasoning ?? 0;
    total.total += u.totalTokens;
  }
  return total;
};

// The editor adds each section to the lead's usage. Each lane gets only its own ledger.
// `before` is the conversation's usage when the request began: what it used is the rest.
export function reportReply(
  sink: TurnSink,
  answer: EntryRecord | undefined,
  usage: Readonly<UsageState> | undefined,
  window: number | null,
  agent?: string,
  before?: Readonly<UsageState>,
) {
  const text = textOf(answer);
  if (text) sink.event({ kind: 'message', text }, agent);
  const last = answer?.model?.[0];
  if (last?.role === 'assistant') {
    const total = totalOf(usage);
    const began = totalOf(before);
    const u = last.usage;
    sink.event(
      {
        kind: 'usage',
        total,
        last: {
          input: u.input,
          cached: u.cacheRead,
          output: u.output,
          reasoning: u.reasoning ?? 0,
          total: u.totalTokens,
        },
        window,
        request: {
          input: Math.max(0, total.input - began.input),
          cached: Math.max(0, total.cached - began.cached),
          output: Math.max(0, total.output - began.output),
          reasoning: Math.max(0, total.reasoning - began.reasoning),
          total: Math.max(0, total.total - began.total),
        },
      },
      agent,
    );
  }
  return text;
}
