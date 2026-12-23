// A local pi model for a synthesizer test. It emits scripted music responses
// through the same stream interface as a provider and has no network transport.
import { createModels, createProvider } from '@earendil-works/pi-ai/models';
import type { AssistantMessage, Model, StreamFunction } from '@earendil-works/pi-ai';
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai/utils/event-stream';
export const fixtureModel: Model<'openai-responses'> = {
  id: 'studio',
  name: 'Studio',
  api: 'openai-responses',
  provider: 'fixture',
  baseUrl: 'https://fixture.invalid',
  reasoning: false,
  input: ['text', 'image'],
  contextWindow: 32000,
  maxTokens: 1024,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
};
export function musicProvider(
  answer: (
    ...args: Parameters<StreamFunction>
  ) => Promise<AssistantMessage['content']> | AssistantMessage['content'],
  ...chosen: Model<'openai-responses'>[]
) {
  const stream: StreamFunction = (model, context, options) => {
    const result = createAssistantMessageEventStream();
    const message: AssistantMessage = {
      role: 'assistant',
      api: model.api,
      provider: model.provider,
      model: model.id,
      content: [],
      timestamp: Date.now(),
      stopReason: 'stop',
      usage: {
        input: 12,
        output: 4,
        cacheRead: 0,
        cacheWrite: 0,
        totalTokens: 16,
        cost: { ...model.cost, total: 0 },
      },
    };
    result.push({ type: 'start', partial: structuredClone(message) });
    void Promise.resolve()
      .then(() => answer(model, context, options))
      .then(content => {
        message.content = content;
        const reason = content.some(p => p.type === 'toolCall') ? 'toolUse' : 'stop';
        message.stopReason = reason;
        result.push({ type: 'done', reason, message });
      })
      .catch((error: unknown) => {
        message.stopReason = 'error';
        if (error instanceof Error) message.errorMessage = error.message;
        result.push({ type: 'error', reason: 'error', error: message });
      });
    return result;
  };
  const models = createModels({
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  models.setProvider(
    createProvider({
      id: 'fixture',
      models: chosen.length ? chosen : [fixtureModel],
      auth: { apiKey: { name: 'Fixture', resolve: async () => ({ auth: {} }) } },
      api: { stream, streamSimple: stream },
    }),
  );
  return { models, provider: 'fixture' };
}
