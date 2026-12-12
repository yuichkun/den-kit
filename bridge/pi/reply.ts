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

// The editor adds each section to the lead's usage. Each lane gets only its own ledger.
export function reportReply(
  sink: TurnSink,
  answer: EntryRecord | undefined,
  usage: Readonly<UsageState> | undefined,
  window: number | null,
  agent?: string,
) {
  const text = textOf(answer);
  if (text) sink.event({ kind: 'message', text }, agent);
  const last = answer?.model?.[0];
  if (last?.role === 'assistant') {
    const total = { input: 0, cached: 0, output: 0, reasoning: 0, total: 0 };
    for (const u of Object.values(usage?.models ?? {})) {
      total.input += u.input;
      total.cached += u.cacheRead;
      total.output += u.output;
      total.reasoning += u.reasoning ?? 0;
      total.total += u.totalTokens;
    }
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
      },
      agent,
    );
  }
  return text;
}
