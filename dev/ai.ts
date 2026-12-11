// The developer chooses a route at launch. Only the host reads its environment.
import { join } from 'node:path';
import { homedir } from 'node:os';
import { RuntimeHost, emptyRoutes } from '../bridge/pi/host.ts';
import { ConversationEngine } from '../bridge/pi/engine.ts';
import { listModels, type Route } from '../bridge/pi/providers.ts';
import { readState, writeState } from '../desktop/ai-store.ts';
import type { AISettings } from '../src/host/ai.ts';

export const developmentData = () => join(homedir(), '.den-kit', 'development');
export async function developmentAI(env: NodeJS.ProcessEnv, directory: string) {
  const id = env.KIT_AI_ROUTE;
  const key = env.KIT_AI_API_KEY;
  const initial = emptyRoutes();
  const prefs = join(directory, 'models.json');
  let settings = readState<Partial<Record<Route, AISettings>>>(prefs, () => ({}));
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
        settings:
          previous && catalog.some(m => m.id === previous.model)
            ? previous
            : { model: catalog[0].id, effort: '', speed: '' },
      };
      initial.using = id;
    }
  }
  return new RuntimeHost({
    initial,
    engine: () => new ConversationEngine(join(directory, 'conversations')),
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
