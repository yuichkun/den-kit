// Host-owned route selection. The public methods return only labels, settings and status.
import type {
  AIAccess,
  AIModel,
  AISettings,
  AISettingsInfo,
  AIWay,
  RuntimeStatus,
} from '../../src/host/ai.ts';
import type { AgentRuntime, SteerRequest, TurnRequest, TurnSink } from '../runtime.ts';
import type { ConversationEngine } from './engine.ts';
import { MAX_SECTIONS } from './limits.ts';
import { offeredModels, type Connection, type Route } from './providers.ts';

export type Engine = Pick<
  ConversationEngine,
  'start' | 'result' | 'steer' | 'stop' | 'conversation' | 'forget' | 'close'
>;
export interface SavedWay {
  accountLabel?: string;
  catalog: Connection['catalog'];
  settings: AISettings;
  sealed?: string;
}
export interface RouteState {
  using: Route | null;
  enabled: Partial<Record<Route, SavedWay>>;
}
export interface HostSetup {
  initial: RouteState;
  reload?: () => Promise<RouteState>;
  setupHint?: string;
  engine: () => Engine;
  enable: (route: Route, signal: AbortSignal) => Promise<Omit<SavedWay, 'settings'> | null>;
  secret: (route: Route, way: SavedWay) => Promise<string | undefined>;
  save: (state: RouteState) => void;
  usage: () => Promise<void>;
  remove?: (route: Route, way: SavedWay) => Promise<void>;
}
const labels: Record<Route, Omit<AIWay, 'state'>> = {
  plan: {
    id: 'plan',
    kind: 'sign-in',
    name: 'ChatGPT plan',
    enableLabel: 'Continue with ChatGPT',
    note: 'Requests and shared work are sent to OpenAI and use your ChatGPT plan allowance.',
    usage: true,
  },
  openai: {
    id: 'openai',
    kind: 'key',
    name: 'OpenAI API key',
    note: 'Requests use your API account. Enter the key in the separate app window.',
    usage: false,
  },
  anthropic: {
    id: 'anthropic',
    kind: 'key',
    name: 'Anthropic API key',
    note: 'Requests use your API account. Enter the key in the separate app window.',
    usage: false,
  },
  ollama: {
    id: 'ollama',
    kind: 'local',
    name: 'Ollama',
    note: 'Run a tool-capable model on this computer.',
    usage: false,
  },
};
function route(id: string): Route {
  if (!Object.hasOwn(labels, id)) throw Error('Unknown connection.');
  return id as Route;
}
export const emptyRoutes = (): RouteState => ({ using: null, enabled: {} });
function modelList(id: Route, way: SavedWay): AIModel[] {
  return offeredModels({ route: id, catalog: way.catalog });
}
function resolveSettings(settings: AISettings, models: AIModel[]): AISettings | null {
  const model = models.find(m => (settings.model ? m.id === settings.model : m.isDefault));
  if (
    !model ||
    (settings.effort && !model.efforts.includes(settings.effort)) ||
    (settings.speed && !model.speeds.some(s => s.id === settings.speed))
  )
    return null;
  return { ...settings, model: model.id };
}
function settingsAfterSetup(models: AIModel[], previous?: AISettings): AISettings {
  const model = models.find(item => item.id === previous?.model) ?? models[0];
  if (!model) throw Error('No tool-capable models available.');
  return {
    model: model.id,
    effort: previous && model.efforts.includes(previous.effort) ? previous.effort : '',
    speed: previous && model.speeds.some(s => s.id === previous.speed) ? previous.speed : '',
  };
}

export class RuntimeHost implements AgentRuntime {
  private saved: RouteState;
  private readonly setup: HostSetup;
  private engine: Engine | null = null;
  private failure = '';
  private changing = false;
  private closed = false;
  private readonly starting = new Set<string>();
  private readonly active = new Map<string, TurnSink>();
  private readonly pending = new Map<Route, AbortController>();
  private readonly errors = new Map<Route, string>();
  private readonly listeners = new Set<(state: RuntimeStatus) => void>();
  constructor(setup: HostSetup) {
    this.setup = setup;
    this.saved = setup.initial;
  }
  private get worker() {
    return (this.engine ??= this.setup.engine());
  }
  get status(): RuntimeStatus {
    if (this.failure)
      return { state: 'error', detail: this.failure, fix: 'Restart AI in Settings.' };
    const id = this.saved.using;
    const way = id && this.saved.enabled[id];
    const model = way && way.catalog.find(m => m.id === way.settings.model);
    if (!model)
      return { state: 'setup', fix: this.setup.setupHint ?? 'Choose a connection in Settings.' };
    return {
      state: 'ok',
      model: model.name,
      capabilities: {
        musicEditsOnly: true,
        images: model.images,
        subAgents: MAX_SECTIONS,
        webSearch: model.webSearch === true,
        conversations: 'kept',
      },
      plan:
        id === 'plan'
          ? {
              name: 'Using ChatGPT plan' + (way.accountLabel ? ' · ' + way.accountLabel : ''),
              rateLimit: null,
            }
          : null,
    };
  }
  private update() {
    for (const cb of this.listeners) cb(this.status);
  }
  onStatus(cb: (state: RuntimeStatus) => void) {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  }
  private commit(next: RouteState) {
    this.setup.save(next);
    this.saved = next;
    this.update();
  }
  private idle() {
    if (this.active.size || this.changing || this.closed)
      throw Error('Wait for the current request.');
  }
  ways() {
    return {
      ways: Object.entries(labels).map(([key, label]): AIWay => {
        const id = route(key);
        const error = this.errors.get(id);
        const state: AIWay['state'] = this.pending.has(id)
          ? { is: 'turning-on', step: 'waiting' }
          : this.saved.enabled[id]
            ? { is: 'on', setupError: error }
            : error
              ? { is: 'error', message: error }
              : { is: 'off' };
        return { ...label, state };
      }),
      using: this.saved.using,
    };
  }
  private info(): AISettingsInfo | null {
    const id = this.saved.using,
      way = id && this.saved.enabled[id];
    return id && way
      ? {
          settings: way.settings,
          models: modelList(id, way),
          aiBusy: this.active.size > 0,
          runtime: this.status,
        }
      : null;
  }
  readonly settings = {
    info: async () => this.info(),
    save: async (settings: AISettings) => {
      this.idle();
      const id = this.saved.using,
        way = id && this.saved.enabled[id];
      const choice = id && way && resolveSettings(settings, modelList(id, way));
      if (!id || !way || !choice) throw Error('Choose an offered model setting.');
      this.commit({
        ...this.saved,
        enabled: { ...this.saved.enabled, [id]: { ...way, settings: choice } },
      });
      return this.info()!;
    },
  };
  readonly access: AIAccess = {
    info: async () => ({ ...this.ways(), aiBusy: this.active.size > 0 || this.changing }),
    turnOn: async key => {
      this.idle();
      const id = route(key);
      if (this.pending.has(id) || (this.saved.enabled[id] && id !== 'plan')) return;
      const control = new AbortController();
      this.pending.set(id, control);
      this.errors.delete(id);
      void this.setup
        .enable(id, control.signal)
        .then(row => {
          if (!row || control.signal.aborted || this.closed) return;
          const models = offeredModels({ route: id, catalog: row.catalog });
          const settings = settingsAfterSetup(models, this.saved.enabled[id]?.settings);
          this.commit({
            using: this.saved.using ?? id,
            enabled: {
              ...this.saved.enabled,
              [id]: { ...row, settings },
            },
          });
        })
        .catch(() => {
          if (!control.signal.aborted)
            this.errors.set(
              id,
              id === 'plan'
                ? 'Sign-in is unavailable.'
                : 'Could not connect. Check the connection and try again.',
            );
        })
        .finally(() => {
          this.pending.delete(id);
          this.update();
        });
    },
    cancel: async key => {
      this.pending.get(route(key))?.abort();
    },
    use: key => this.use(key),
    remove: key => this.remove(key),
    reconnect: () => this.restart(),
    openUsage: async key => {
      if (route(key) !== 'plan' || !this.saved.enabled.plan) throw Error('Usage is unavailable.');
      await this.setup.usage();
    },
  };
  async use(key: string) {
    this.idle();
    const id = route(key);
    if (!this.saved.enabled[id]) throw Error('Enable the connection first.');
    this.commit({ ...this.saved, using: id });
  }
  async remove(key: string) {
    this.idle();
    const id = route(key);
    const way = this.saved.enabled[id];
    if (!way) return;
    this.changing = true;
    try {
      this.pending.get(id)?.abort();
      await this.setup.remove?.(id, way);
      const enabled = { ...this.saved.enabled };
      delete enabled[id];
      const using =
        this.saved.using === id ? ((Object.keys(enabled)[0] as Route) ?? null) : this.saved.using;
      this.commit({ enabled, using });
      this.errors.delete(id);
    } finally {
      this.changing = false;
    }
  }

  startTurn(request: TurnRequest, sink: TurnSink) {
    const id = this.saved.using,
      way = id && this.saved.enabled[id];
    if (!id || !way || this.closed || this.changing || this.pending.has(id) || this.failure)
      throw Error('Choose a connection first.');
    this.active.set(request.id, sink);
    this.starting.add(request.id);
    const outcome: TurnSink = {
      modelTiming: sink.modelTiming,
      call: sink.call,
      event: (event, agent) => {
        if (!this.active.has(request.id)) return;
        if (event.kind === 'done' && !agent) {
          this.active.delete(request.id);
          this.starting.delete(request.id);
          this.update();
        }
        sink.event(event, agent);
      },
    };
    void this.setup
      .secret(id, way)
      .then(credential => {
        this.starting.delete(request.id);
        if (this.active.has(request.id))
          this.worker.start(
            request,
            { route: id, catalog: way.catalog, credential },
            way.settings,
            outcome,
          );
      })
      .catch(() =>
        outcome.event({
          kind: 'done',
          status: 'failed',
          ms: 0,
          error: { message: 'Could not open this connection.' },
        }),
      );
  }
  steer(request: SteerRequest, sink: TurnSink) {
    void this.worker.steer(request, sink).catch(() =>
      sink.event({
        kind: 'done',
        status: 'failed',
        ms: 0,
        error: { message: 'Could not add this follow-up.', code: 'refused' },
      }),
    );
  }
  stopTurn(id: string) {
    const sink = this.active.get(id);
    if (!sink) return;
    if (this.starting.delete(id)) {
      this.active.delete(id);
      sink.event({ kind: 'done', status: 'interrupted', ms: 0 });
      this.update();
      return;
    }
    void this.engine?.stop(id).catch(() => this.crashed());
  }
  toolResult(...args: Parameters<Engine['result']>) {
    this.engine?.result(...args);
  }
  conversation(id: string) {
    return this.worker.conversation(id);
  }
  forget(id: string) {
    return this.worker.forget(id);
  }
  crashed() {
    this.engine = null;
    this.starting.clear();
    this.failure = 'The AI process stopped.';
    for (const [id, sink] of this.active) {
      this.active.delete(id);
      sink.event({ kind: 'done', status: 'failed', ms: 0, error: { message: this.failure } });
    }
    this.update();
  }
  async restart() {
    this.idle();
    this.changing = true;
    try {
      await this.engine?.close();
      this.engine = null;
      if (this.setup.reload) this.saved = await this.setup.reload();
      this.failure = '';
      void this.worker;
      this.update();
    } finally {
      this.changing = false;
    }
  }
  async stop() {
    this.closed = true;
    for (const p of this.pending.values()) p.abort();
    for (const id of this.active.keys()) this.stopTurn(id);
    await this.engine?.close();
    this.engine = null;
  }
}
