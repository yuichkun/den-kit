// The developer chooses a route at launch. Only the host reads its environment.
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { RuntimeHost, emptyRoutes } from '../bridge/pi/host.ts';
import { ConversationEngine } from '../bridge/pi/engine.ts';
import { listModels, type Route } from '../bridge/pi/providers.ts';
import { conversationAccess, readState, writeState } from '../desktop/ai-store.ts';
import type { AISettings } from '../src/host/ai.ts';

export const developmentData = () => join(homedir(), '.den-kit', 'development');
export async function developmentAI(env: NodeJS.ProcessEnv, directory: string) {
  const id = env.KIT_AI_ROUTE;
  const key = env.KIT_AI_API_KEY;
  const prefs = join(directory, 'models.json');
  let settings: Partial<Record<Route, AISettings>> = {};
  async function load() {
    settings = readState(prefs, () => ({}));
    const initial = emptyRoutes();
    if (id === 'openai' || id === 'anthropic' || id === 'ollama') {
      const catalog = await listModels(
        id,
        id === 'ollama' ? undefined : key,
        new AbortController().signal,
      );
      if (catalog.length) {
        const previous = settings[id];
        initial.enabled[id] = {
          catalog,
          owner:
            id !== 'ollama' && key ? createHash('sha256').update(key).digest('hex') : undefined,
          settings:
            previous && catalog.some(m => m.id === previous.model)
              ? previous
              : { model: catalog[0].id, effort: '', speed: '' },
        };
        initial.using = id;
      }
    }
    return initial;
  }
  return new RuntimeHost({
    initial: await load().catch(() => emptyRoutes()),
    reload: load,
    setupHint: 'Set KIT_AI_ROUTE and verify its model connection, then reconnect.',
    engine: () => new ConversationEngine(join(directory, 'conversations')),
    ...conversationAccess(join(directory, 'conversations'), async () => 'new'),
    enable: async () => null,
    secret: async route => (route === 'ollama' ? undefined : key),
    usage: async () => {},
    save: state => {
      if (state.using) {
        const next = { ...settings, [state.using]: state.enabled[state.using]!.settings };
        writeState(prefs, next);
        settings = next;
      }
    },
  });
}
