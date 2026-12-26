// First-party catalogs are fetched when the host enables a connection and again when the app starts.
// The editor sees the offered models. The runtime receives just the selected connection.
import {
  createModels,
  createProvider,
  getSupportedThinkingLevels,
  type Provider,
} from '@earendil-works/pi-ai/models';
import { OPENAI_MODELS } from '@earendil-works/pi-ai/providers/openai.models';
import { openAIResponsesApi } from '@earendil-works/pi-ai/api/openai-responses.lazy';
import { ANTHROPIC_MODELS } from '@earendil-works/pi-ai/providers/anthropic.models';
import { anthropicMessagesApi } from '@earendil-works/pi-ai/api/anthropic-messages.lazy';
import type { Api, Model } from '@earendil-works/pi-ai';
import type { AIModel, PlanLimit } from '../../src/host/ai.ts';

export type Route = 'plan' | 'openai' | 'anthropic' | 'ollama';
export interface CatalogItem {
  webSearch?: boolean;
  fast?: boolean;
  efforts?: string[];
  id: string;
  name: string;
  images: boolean;
  /** Hosted models have a fixed window. A local model needs to be loaded to know it. */
  contextWindow?: number;
}
export interface Connection {
  route: Route;
  catalog: CatalogItem[];
  credential?: string;
}
const local = 'http://127.0.0.1:11434';
const object = (x: unknown): x is Record<string, unknown> => !!x && typeof x === 'object';
const rows = (x: unknown): Record<string, unknown>[] => (Array.isArray(x) ? x.filter(object) : []);

function modelReader(signal: AbortSignal, request = fetch) {
  return async (url: string, init: RequestInit = {}, timeout = 12_000) => {
    const response = await request(url, {
      ...init,
      redirect: 'error',
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
    });
    if (!response.ok) throw Error(`Could not verify this connection (HTTP ${response.status}).`);
    const body: unknown = await response.json();
    if (!object(body)) throw Error('The model information could not be read.');
    return body;
  };
}

// Only Responses lets Pi ask Ollama to reject an oversized prompt, including a summary.
// https://github.com/ollama/ollama/blob/v0.40.16/openai/responses.go#L874-L898
async function ollamaModel(
  item: CatalogItem,
  signal: AbortSignal,
): Promise<Model<'openai-responses'>> {
  const json = modelReader(signal);
  const { version } = await json(local + '/api/version');
  const match = typeof version === 'string' && /^(\d+)\.(\d+)\.(\d+)(?:\+.*)?$/.exec(version);
  const [major, minor, patch] = match ? match.slice(1).map(Number) : [];
  if (!match || (major === 0 && (minor < 40 || (minor === 40 && patch < 16))))
    throw Error('Ollama needs an update.');

  // An empty chat loads only the chosen model with the server's own settings.
  await json(
    local + '/api/chat',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: item.id, stream: false }),
    },
    120_000,
  );
  const loaded = rows((await json(local + '/api/ps')).models);
  const selected = (m: Record<string, unknown>) => m.name === item.id || m.model === item.id;
  let running = loaded.find(selected);
  // Copies made with ollama cp can share a runner under the first name loaded.
  if (!running && loaded.length) {
    const tags = await json(local + '/api/tags');
    const digest = rows(tags.models).find(selected)?.digest;
    if (typeof digest === 'string' && digest) running = loaded.find(m => m.digest === digest);
  }
  const contextWindow = running?.context_length;
  if (
    typeof contextWindow !== 'number' ||
    !Number.isSafeInteger(contextWindow) ||
    contextWindow <= 0
  )
    throw Error('Ollama context length unavailable.');
  return {
    id: item.id,
    name: item.name,
    provider: 'ollama',
    api: 'openai-responses',
    baseUrl: local + '/v1',
    input: item.images ? ['text', 'image'] : ['text'],
    reasoning: false,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    contextWindow,
    maxTokens: Math.min(contextWindow, 4096),
    samplingParams: { truncation: 'disabled' },
  };
}

// Register only direct model transports and the credential supplied by this host.
function catalogFor(route: Route): Model<Api>[] {
  return route === 'ollama'
    ? []
    : route === 'anthropic'
      ? Object.values(ANTHROPIC_MODELS).filter(
          m => m.api === 'anthropic-messages' && m.baseUrl === 'https://api.anthropic.com',
        )
      : Object.values(OPENAI_MODELS).filter(
          m => m.api === 'openai-responses' && m.baseUrl === 'https://api.openai.com/v1',
        );
}

export async function listModels(
  route: Route,
  key: string | undefined,
  signal: AbortSignal,
  request = fetch,
): Promise<CatalogItem[]> {
  const json = modelReader(signal, request);
  if (route === 'ollama') {
    const { models } = await json(local + '/api/tags');
    const result: CatalogItem[] = [];
    for (const row of rows(models)) {
      if (typeof row.name !== 'string') continue;
      const show = await json(local + '/api/show', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model: row.name }),
      });
      if (!Array.isArray(show.capabilities) || !show.capabilities.includes('tools')) continue;
      result.push({
        id: row.name,
        name: row.name,
        images: show.capabilities.includes('vision'),
      });
    }
    return result;
  }
  if (!key) throw Error('The connection needs authorization.');
  const known = new Map(catalogFor(route).map(model => [model.id, model]));
  const result: CatalogItem[] = [];
  let url =
    route === 'anthropic'
      ? 'https://api.anthropic.com/v1/models?limit=100'
      : 'https://api.openai.com/v1/models';
  const headers: Record<string, string> =
    route === 'anthropic'
      ? { 'x-api-key': key, 'anthropic-version': '2023-06-01' }
      : { authorization: 'Bearer ' + key };
  const cursors = new Set<string>();
  while (url) {
    const page = await json(url, { headers });
    for (const row of rows(route === 'plan' ? page.models : page.data)) {
      if (route === 'plan' && row.visibility !== 'list') continue;
      const id = route === 'plan' ? row.slug : row.id;
      if (typeof id !== 'string') continue;
      const model = known.get(id);
      if (!model) continue;
      const capabilities = object(row.capabilities) ? row.capabilities : {};
      const serverTools = object(capabilities.server_tools) ? capabilities.server_tools : {};
      const search = object(serverTools.web_search)
        ? serverTools.web_search.supported === true
        : false;
      // A plan shares the Responses transport with API keys. Only use the
      // optional features advertised by this account's own model catalog.
      const plan = route === 'plan';
      const planSearch =
        row.web_search_tool_type === 'text' || row.web_search_tool_type === 'text_and_image';
      const levels =
        plan && Array.isArray(row.supported_reasoning_levels)
          ? rows(row.supported_reasoning_levels).flatMap(level =>
              typeof level.effort === 'string'
                ? [level.effort === 'none' ? 'off' : level.effort]
                : [],
            )
          : undefined;
      // OpenAI's model list reports no capabilities, and every Responses model
      // in the catalog supports web search.
      result.push({
        webSearch: plan ? planSearch : route === 'anthropic' ? search : true,
        ...(plan
          ? {
              fast:
                rows(row.service_tiers).some(tier => tier.id === 'fast') ||
                (Array.isArray(row.additional_speed_tiers) &&
                  row.additional_speed_tiers.includes('fast')),
              efforts: levels,
            }
          : {}),
        id,
        name: typeof row.display_name === 'string' ? row.display_name : model.name,
        images: model.input.includes('image'),
        contextWindow: model.contextWindow,
      });
    }
    url = '';
    if (
      route === 'anthropic' &&
      page.has_more === true &&
      typeof page.last_id === 'string' &&
      !cursors.has(page.last_id)
    ) {
      cursors.add(page.last_id);
      url =
        'https://api.anthropic.com/v1/models?limit=100&after_id=' +
        encodeURIComponent(page.last_id);
    }
  }
  return result;
}

// Only offer a paid speed on API-key models that OpenAI documents with Fast mode.
const fastModels = new Set([
  'gpt-5.6-sol',
  'gpt-6.1-sol',
  'gpt-6.1-terra',
  'gpt-6.2-astra',
  'gpt-6.2-sol',
  'gpt-6.3-astra',
]);
export function supportsFastMode(route: Route, model: CatalogItem) {
  return route === 'plan' ? model.fast === true : route === 'openai' && fastModels.has(model.id);
}

export function offeredModels(c: Connection): AIModel[] {
  const native = catalogFor(c.route);
  return c.catalog.map((item, index) => {
    const model = native.find(m => m.id === item.id);
    return {
      id: item.id,
      name: item.name,
      isDefault: index === 0,
      speeds: supportsFastMode(c.route, item)
        ? [
            {
              id: 'fast',
              name: 'Fast',
              description:
                c.route === 'plan'
                  ? 'Faster replies can use more of your plan allowance.'
                  : 'Lower latency at a higher API rate.',
            },
          ]
        : [],
      efforts: model?.reasoning
        ? getSupportedThinkingLevels(model).filter(
            level => !item.efforts || item.efforts.includes(level),
          )
        : [],
    };
  });
}

// These subscription windows are optional. API request/token throughput
// limits and token counts reveal nothing about plan usage.
export function planLimit(headers: Record<string, string>): PlanLimit | undefined {
  let busiest: PlanLimit | undefined;
  for (const window of ['primary', 'secondary']) {
    const prefix = 'x-codex-' + window;
    const raw = headers[prefix + '-used-percent'];
    const usedPercent = Number(raw);
    if (!raw?.trim() || !Number.isFinite(usedPercent) || usedPercent < 0 || usedPercent > 100)
      continue;
    if (busiest && busiest.usedPercent >= usedPercent) continue;
    const reset = Number(headers[prefix + '-reset-at']);
    busiest = {
      usedPercent,
      resetsAt: Number.isSafeInteger(reset) && reset > 0 && reset < 8640000000000 ? reset : null,
    };
  }
  return busiest && { ...busiest, usedPercent: Math.round(busiest.usedPercent) };
}

export function connectionModels(c: Connection, usage?: (limit: PlanLimit) => void) {
  const models = createModels({
    authContext: { env: async () => undefined, fileExists: async () => false },
  });
  const auth = {
    apiKey: {
      name: 'Selected connection',
      resolve: async () => ({ auth: { apiKey: c.route === 'ollama' ? 'ollama' : c.credential } }),
    },
  };
  let provider: Provider;
  if (c.route === 'ollama') {
    provider = createProvider({
      id: 'ollama',
      baseUrl: local + '/v1',
      models: [],
      fetchModels: async ({ signal }) => [await ollamaModel(c.catalog[0], signal)],
      auth,
      api: openAIResponsesApi(),
    });
  } else {
    if (!c.credential) throw Error('The connection needs authorization.');
    const anthropic = c.route === 'anthropic';
    const id = anthropic ? 'anthropic' : 'openai';
    const baseUrl = anthropic ? 'https://api.anthropic.com' : 'https://api.openai.com/v1';
    const catalog = catalogFor(c.route).filter(model => c.catalog.some(m => m.id === model.id));
    provider = createProvider({
      id,
      baseUrl,
      models: catalog,
      auth,
      api: anthropic ? anthropicMessagesApi() : openAIResponsesApi(),
    });
  }
  if (c.route === 'plan' && usage) {
    const stream = provider.streamSimple.bind(provider);
    provider.streamSimple = (model, context, options) =>
      stream(model, context, {
        ...options,
        onResponse(response, selected) {
          const limit = planLimit(response.headers);
          if (limit) usage(limit);
          return options?.onResponse?.(response, selected);
        },
      });
  }
  models.setProvider(provider);
  return { models, provider: provider.id };
}
