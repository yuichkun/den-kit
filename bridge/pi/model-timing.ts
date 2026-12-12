// Observe a single turn's own model registry. Each actual HTTP attempt gets a number, including retries.
import type { AssistantMessage } from '@earendil-works/pi-ai';
import type { Models } from '@earendil-works/pi-ai/models';
import {
  GenerationTask,
  ToolTask,
  hook,
  type ConversationId,
  type ToolExecutionResult,
} from '@earendil-works/pi-durable';
import { KIT_TOOL_NAMES } from '../../src/ai/llm-spec.ts';
import type { EditRefusal } from '../edit-refusal.ts';
import type { ModelObserver, ModelTiming, ToolOutcome } from '../ai-timing.ts';

type Instructions = Map<string, { round: number; instruction: number; tool: string } | undefined>;

function toolResult(result: ToolExecutionResult): ToolOutcome {
  if (!result.isError) return 'tool_success';
  const code = result.diagnostics?.find(d => d.severity === 'error')?.code;
  if (code === 'invalid_arguments' || code === 'tool_unavailable' || code === 'blocked')
    return code;
  if (code === 'interrupted' || code === 'aborted' || code === 'abandoned') return 'interrupted';
  return 'tool_error';
}

function field(value: unknown, name: string): unknown {
  return value && typeof value === 'object' && name in value ? Reflect.get(value, name) : undefined;
}

export function observeModelRequests(models: Models, write: ModelObserver) {
  // The same call ID can occur in different sections. Bind the terminal stream
  // message to its conversation before the harness validates the tool calls.
  const responses = new WeakMap<AssistantMessage, Instructions>();
  const pending = new Map<ConversationId, Instructions>();
  function finish(
    conversation: ConversationId,
    call: string,
    outcome: ToolOutcome,
    refusal?: EditRefusal,
  ) {
    const calls = pending.get(conversation);
    const instruction = calls?.get(call);
    if (!calls || !instruction) return;
    calls.delete(call);
    write({
      event: 'model.toolOutcome',
      boundary: 'tool-result',
      at: performance.timeOrigin + performance.now(),
      ...instruction,
      outcome,
      ...(refusal && { refusal }),
    });
  }
  const stream = models.streamSimple.bind(models);
  let sequence = 0;
  models.streamSimple = (model, context, options) => {
    const calls: Instructions = new Map();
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
        calls.clear();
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
        if (event.type === 'toolcall_end' && round) {
          const { id, name } = event.toolCall;
          const tool = KIT_TOOL_NAMES.has(name) ? name : 'other';
          const position = { round, instruction: ++instruction, tool };
          // Ambiguous IDs still get a receipt, never an inferred result.
          calls.set(id, calls.has(id) ? undefined : position);
          mark('model.toolReady', 'tool-instruction', position);
        }
        if (event.type === 'done' && calls.size) responses.set(event.message, calls);
        yield event;
      }
    };
    return events;
  };
  return {
    finish,
    hooks: [
      hook(GenerationTask, {
        afterResponse(message, api) {
          const calls = responses.get(message);
          if (calls) pending.set(api.conversationId, calls);
          else pending.delete(api.conversationId);
        },
      }),
      hook(ToolTask, {
        afterTool(call, result, api) {
          // This hook also sees validation failures that never reached execute().
          if (!call.parent) finish(api.conversationId, call.id, toolResult(result));
          return undefined;
        },
      }),
    ],
  };
}
