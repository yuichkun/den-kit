import { BACKGROUND_CONTEXT as ctx } from '@earendil-works/chord/context';
import type { Conversation, LiveState } from '@earendil-works/pi-durable';
import type { TurnSink } from '../runtime.ts';

export async function watchProgress(conversation: Conversation, sink: TurnSink) {
  const watch = await conversation.watch(ctx);
  let previous = '',
    lastRetry: number | undefined;
  watch.start(async change => {
    if (change.kind !== 'value') return;
    const generation = (change.value.docs['pi.live'] as LiveState | undefined)?.generation;
    if (!generation) {
      previous = '';
      lastRetry = undefined;
      return;
    }
    if (generation.retry && generation.retry.at !== lastRetry) {
      lastRetry = generation.retry.at;
      sink.event({ kind: 'retrying', message: 'Trying the model again.' });
    }
    const text =
      generation.message?.content
        .flatMap(part => (part.type === 'text' ? [part.text] : []))
        .join('') ?? '';
    if (text.length > previous.length && text.startsWith(previous))
      sink.event({ kind: 'delta', text: text.slice(previous.length) });
    previous = text;
  });
  return async () => {
    await watch.stop();
  };
}
