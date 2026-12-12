// Observe a single turn's own model registry. Each actual HTTP attempt gets a number, including retries.
import type { Models } from '@earendil-works/pi-ai/models';
import type { ModelObserver, ModelTiming } from '../ai-timing.ts';

function field(value: unknown, name: string): unknown {
  return value && typeof value === 'object' && name in value ? Reflect.get(value, name) : undefined;
}

export function observeModelRequests(models: Models, write: ModelObserver) {
  const stream = models.streamSimple.bind(models);
  let sequence = 0;
  models.streamSimple = (model, context, options) => {
    let modelId = model.id;
    let effort: string = options?.reasoning ?? 'default';
    let round = 0,
      first = false,
      output = false,
      instruction = 0;
    const mark = (
      event: ModelTiming['event'],
      boundary: ModelTiming['boundary'],
      extra: Partial<ModelTiming> = {},
    ) => {
      if (round)
        write({ round, event, boundary, at: performance.timeOrigin + performance.now(), ...extra });
    };
    const transport = options?.fetch ?? globalThis.fetch;
    const events = stream(model, context, {
      ...options,
      onPayload: async (payload, currentModel) => {
        const replacement = await options?.onPayload?.(payload, currentModel);
        const request = replacement ?? payload;
        const id = field(request, 'model');
        const level =
          field(field(request, 'reasoning'), 'effort') ??
          field(request, 'reasoning_effort') ??
          field(field(request, 'output_config'), 'effort');
        if (typeof id === 'string') modelId = id;
        if (typeof level === 'string') effort = level;
        return replacement;
      },
      fetch: async (...args) => {
        round = ++sequence;
        first = false;
        output = false;
        instruction = 0;
        mark('model.send', 'fetch', { model: modelId, effort });
        const response = await transport(...args);
        const at = performance.timeOrigin + performance.now();
        mark('model.headers', 'headers', { at });
        mark('model.firstResponse', 'headers', { at });
        return response;
      },
      onProviderStreamEvent: (data, currentModel) => {
        if (!first) {
          first = true;
          mark('model.firstStreamEvent', 'stream-event');
        }
        return options?.onProviderStreamEvent?.(data, currentModel);
      },
    });
    const iterate = events[Symbol.asyncIterator].bind(events);
    events[Symbol.asyncIterator] = async function* () {
      for await (const event of { [Symbol.asyncIterator]: iterate }) {
        if (
          !output &&
          (event.type === 'thinking_start' ||
            event.type === 'text_start' ||
            event.type === 'toolcall_start')
        ) {
          output = true;
          mark('model.firstOutput', 'output-item');
        }
        if (event.type === 'toolcall_end')
          mark('model.toolReady', 'tool-instruction', {
            instruction: ++instruction,
            tool: event.toolCall.name,
          });
        yield event;
      }
    };
    return events;
  };
}
