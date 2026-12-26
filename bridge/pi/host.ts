// Host-owned route selection. The public methods return only labels, settings and status.
import type {
  AIAccess,
  AIModel,
  AISettings,
  AISettingsInfo,
  AIWay,
  LlmError,
  PlanLimit,
  RuntimeStatus,
} from '../../src/host/ai.ts';
import {
  steerAfterTurn,
  type AgentRuntime,
  type SteerRequest,
  type TurnRequest,
  type TurnSink,
} from '../runtime.ts';
import type { ConversationEngine, EngineSink } from './engine.ts';
import { MAX_PARENT_TURNS, MAX_SECTIONS } from './limits.ts';
import { offeredModels, type Connection, type Route } from './providers.ts';
import { requestFailure } from './request-failure.ts';

export type Engine = Pick<
  ConversationEngine,
  'start' | 'result' | 'steer' | 'stop' | 'conversation' | 'forget' | 'close'
>;
export interface SavedWay {
  accountLabel?: string;
  /** A host-only opaque identifier for the saved account or key. */
  owner?: string;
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
  secret: (route: Route, way: SavedWay, rejected?: string) => Promise<string | undefined>;
  /** Lists the models a connected way offers today, so models released after it was connected appear. */
  models?: (
    route: Route,
    credential: string | undefined,
    signal: AbortSignal,
  ) => Promise<Connection['catalog']>;
  save: (state: RouteState) => void;
  usage: () => Promise<void>;
  remove?: (route: Route, way: SavedWay) => Promise<void>;
  history?: (
    thread: string,
    route: Route,
    way: SavedWay,
    destination: string,
  ) => Promise<'continue' | 'new' | 'cancel'>;
  remember?: (thread: string, route: Route, way: SavedWay) => void;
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
/** The model a saved way uses, by name, with its effort and the name of its speed. */
function choiceOf(id: Route, way: SavedWay): AIWay['choice'] {
  const model = modelList(id, way).find(m => m.id === way.settings.model);
  if (!model) return undefined;
  const speed = model.speeds.find(s => s.id === way.settings.speed)?.name ?? '';
  return { model: model.name, effort: way.settings.effort, speed };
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

interface ActiveTurn {
  sink: TurnSink;
  waiting?: { request: SteerRequest; sink: TurnSink }[];
}
function refuseFollowUp(sink: TurnSink) {
  sink.event({
    kind: 'done',
    status: 'failed',
    ms: 0,
    error: { message: 'Could not add this follow-up.', code: 'refused' },
  });
}
const reconnect = 'Choose Reconnect AI in the AI panel.';

export class RuntimeHost implements AgentRuntime {
  private saved: RouteState;
  private readonly setup: HostSetup;
  private engine: Engine | null = null;
  private failure = '';
  private changing = false;
  private closed = false;
  private recovering?: ReturnType<typeof setTimeout>;
  private refreshing?: AbortController;
  private retried = false;
  private readonly active = new Map<string, ActiveTurn>();
  private readonly pending = new Map<Route, AbortController>();
  private readonly errors = new Map<Route, string>();
  private readonly renew = new Map<Route, string>();
  private rateLimit: PlanLimit | null = null;
  private readonly listeners = new Set<(state: RuntimeStatus) => void>();
  constructor(setup: HostSetup) {
    this.setup = setup;
    this.saved = setup.initial;
  }
  private get worker() {
    return (this.engine ??= this.setup.engine());
  }
  get status(): RuntimeStatus {
    if (this.pending.size)
      return { state: 'setup', fix: 'Finish or cancel connection setup in Settings first.' };
    if (this.changing) return { state: 'starting' };
    if (this.failure) return { state: 'error', detail: this.failure, fix: reconnect };
    const id = this.saved.using;
    const fix = id && this.renew.get(id);
    if (fix) return { state: 'setup', fix };
    const way = id && this.saved.enabled[id];
    const model = way && way.catalog.find(m => m.id === way.settings.model);
    if (!model)
      return { state: 'setup', fix: this.setup.setupHint ?? 'Choose a connection in Settings.' };
    return {
      state: 'ok',
      model: model.name,
      capabilities: {
        verifyEdits: true,
        images: model.images,
        subAgents: MAX_SECTIONS,
        webSearch: model.webSearch === true,
        conversations: 'kept',
      },
      plan:
        id === 'plan'
          ? {
              name: 'Using ChatGPT plan' + (way.accountLabel ? ' · ' + way.accountLabel : ''),
              rateLimit: this.rateLimit,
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
    this.settled();
    if (this.active.size) throw Error('Wait for the current request.');
  }
  /** Choosing a model or a way waits only for setup: a running turn keeps the settings it started with. */
  private settled() {
    if (this.pending.size) throw Error('Finish or cancel connection setup first.');
    if (this.changing || this.closed) throw Error('Wait for the current request.');
  }
  ways() {
    return {
      ways: Object.entries(labels).map(([key, label]): AIWay => {
        const id = route(key);
        const error = this.errors.get(id) ?? this.renew.get(id);
        const state: AIWay['state'] = this.pending.has(id)
          ? { is: 'turning-on', step: 'waiting' }
          : this.saved.enabled[id]
            ? { is: 'on', setupError: error }
            : error
              ? { is: 'error', message: error }
              : { is: 'off' };
        const way = this.saved.enabled[id];
        return way
          ? { ...label, state, account: way.accountLabel, choice: choiceOf(id, way) }
          : { ...label, state };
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
          aiBusy: this.active.size > 0 || this.changing || this.pending.size > 0,
          runtime: this.status,
        }
      : null;
  }
  readonly settings = {
    info: async () => this.info(),
    save: async (settings: AISettings) => {
      this.settled();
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
    info: async () => ({
      ...this.ways(),
      aiBusy: this.active.size > 0 || this.changing || this.pending.size > 0,
    }),
    turnOn: async key => {
      this.idle();
      const id = route(key);
      if (this.saved.enabled[id] && id !== 'plan') return;
      const control = new AbortController();
      this.pending.set(id, control);
      this.errors.delete(id);
      this.update();
      void this.setup
        .enable(id, control.signal)
        .then(row => {
          if (!row || control.signal.aborted || this.closed) return;
          const models = offeredModels({ route: id, catalog: row.catalog });
          const settings = settingsAfterSetup(models, this.saved.enabled[id]?.settings);
          this.commit({
            using: id,
            enabled: {
              ...this.saved.enabled,
              [id]: { ...row, settings },
            },
          });
          this.renew.delete(id);
          if (id === 'plan') this.rateLimit = null;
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
  /** Fetches each connected way's model list again. A way that fails keeps the list it has. */
  async refreshModels() {
    const list = this.setup.models;
    if (!list) return;
    const control = new AbortController();
    this.refreshing = control;
    try {
      await Promise.all(
        Object.entries(this.saved.enabled).map(async ([key, way]) => {
          if (!way) return;
          const id = route(key);
          try {
            const catalog = await list(id, await this.setup.secret(id, way), control.signal);
            const models = offeredModels({ route: id, catalog });
            // Choices saved meanwhile replace the way; only a new sign-in or key makes it another connection.
            const current = this.saved.enabled[id];
            if (
              !models.length ||
              this.closed ||
              !current ||
              current.owner !== way.owner ||
              current.sealed !== way.sealed ||
              JSON.stringify(catalog) === JSON.stringify(current.catalog)
            )
              return;
            const settings = settingsAfterSetup(models, current.settings);
            this.commit({
              ...this.saved,
              enabled: { ...this.saved.enabled, [id]: { ...current, catalog, settings } },
            });
          } catch {
            // Offline or signed out: the saved list stays, and a request reports the problem.
          }
        }),
      );
    } finally {
      if (this.refreshing === control) this.refreshing = undefined;
    }
  }
  async use(key: string) {
    this.settled();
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
    this.update();
    try {
      await this.setup.remove?.(id, way);
      const enabled = { ...this.saved.enabled };
      delete enabled[id];
      const using = this.saved.using === id ? null : this.saved.using;
      this.commit({ enabled, using });
      this.errors.delete(id);
      this.renew.delete(id);
      if (id === 'plan') this.rateLimit = null;
    } finally {
      this.changing = false;
      this.update();
    }
  }

  private async prepare(request: TurnRequest, id: Route, way: SavedWay) {
    let turn = request;
    if (request.thread && this.setup.history) {
      const destination = [labels[id].name, way.accountLabel].filter(Boolean).join(' · ');
      const choice = await this.setup.history(request.thread, id, way, destination);
      if (choice === 'cancel' || !this.active.has(request.id)) return null;
      if (choice === 'new') turn = { ...request, thread: undefined };
    }
    const credential = await this.setup.secret(id, way);
    return { turn, credential };
  }

  // Reserve shutdown before saving the renderer so another window cannot start a turn.
  prepareForUpdate() {
    if (this.active.size) throw Error('Finish the current AI request before restarting.');
    this.closed = true;
    clearTimeout(this.recovering);
  }
  startTurn(request: TurnRequest, sink: TurnSink) {
    const id = this.saved.using,
      way = id && this.saved.enabled[id];
    if (!id || !way || this.closed || this.changing || this.pending.size || this.failure)
      throw Error('Choose a connection first.');
    if (this.renew.has(id)) throw Error('Renew this connection first.');
    if (this.active.size >= MAX_PARENT_TURNS) {
      sink.event({
        kind: 'done',
        status: 'failed',
        ms: 0,
        error: { message: 'Four AI requests are already running. Wait for one to finish.' },
      });
      return;
    }
    const current: ActiveTurn = { sink, waiting: [] };
    this.active.set(request.id, current);
    const requireRenewal = (error: LlmError) => {
      if (error.code === 'auth' && this.active.get(request.id) === current)
        this.renew.set(id, this.setup.setupHint ?? error.fix ?? error.message);
    };
    const openingFailure = (error: unknown) => {
      const failure = requestFailure(error, id, 'opening');
      // Only the host can tell whether the plan sign-in itself needs renewal.
      if (id === 'plan') requireRenewal(failure);
      return failure;
    };
    const outcome: EngineSink = {
      call: sink.call,
      event: (event, agent) => {
        if (this.active.get(request.id) !== current) return;
        if (event.kind === 'thread' && !agent) this.setup.remember?.(event.thread, id, way);
        if (event.kind === 'done' && !agent) {
          if (id === 'plan' && event.rateLimit) this.rateLimit = event.rateLimit;
          if (id !== 'plan' && event.status === 'failed') requireRenewal(event.error);
          this.active.delete(request.id);
          if (event.status === 'completed') this.retried = false;
          for (const follow of current.waiting ?? []) refuseFollowUp(follow.sink);
          this.update();
        }
        sink.event(event, agent);
      },
    };
    if (id === 'plan') {
      // A change in Settings must never switch an active request to another account.
      outcome.planToken = async rejected => {
        try {
          const token = await this.setup.secret(id, way, rejected);
          if (!token || token === rejected) throw Error('The connection needs authorization.');
          return { token };
        } catch (error) {
          return { error: openingFailure(error).message };
        }
      };
    }
    void this.prepare(request, id, way)
      .then(prepared => {
        if (this.active.get(request.id) !== current) return;
        if (!prepared) return outcome.event({ kind: 'done', status: 'interrupted', ms: 0 });
        const { credential, turn } = prepared;
        this.worker.start(
          turn,
          { route: id, catalog: way.catalog, credential },
          way.settings,
          outcome,
        );
        const waiting = current.waiting;
        current.waiting = undefined;
        if (this.active.get(request.id) === current)
          for (const follow of waiting ?? []) this.sendSteer(follow.request, follow.sink);
      })
      .catch(error =>
        outcome.event({
          kind: 'done',
          status: 'failed',
          ms: 0,
          error: openingFailure(error),
        }),
      );
  }
  steer(request: SteerRequest, sink: TurnSink) {
    const turn = this.active.get(request.target);
    if (!turn) return steerAfterTurn(sink);
    if (turn.waiting) {
      turn.waiting.push({ request, sink });
      return;
    }
    this.sendSteer(request, sink);
  }
  private sendSteer(request: SteerRequest, sink: TurnSink) {
    void this.worker.steer(request, sink).catch(() => refuseFollowUp(sink));
  }
  stopTurn(id: string) {
    const turn = this.active.get(id);
    if (!turn) return;
    if (turn.waiting) {
      this.active.delete(id);
      for (const follow of turn.waiting) steerAfterTurn(follow.sink);
      turn.sink.event({ kind: 'done', status: 'interrupted', ms: 0 });
      this.update();
      return;
    }
    const worker = this.engine;
    void worker?.stop(id).catch(() => {
      if (this.engine === worker) this.crashed();
    });
  }
  toolResult(...args: Parameters<Engine['result']>) {
    this.engine?.result(...args);
  }
  // Editors refresh history on status changes, including a worker failure.
  // Only recovery or an explicit reconnect may relaunch it after a crash.
  private get historyWorker() {
    return this.closed || this.changing || this.failure ? null : this.worker;
  }
  async conversation(id: string) {
    return this.historyWorker?.conversation(id) ?? null;
  }
  async forget(id: string) {
    const worker = this.historyWorker;
    if (!worker) throw Error('Conversation storage is unavailable.');
    await worker.forget(id);
  }
  crashed() {
    this.engine = null;
    this.failure = 'The AI process stopped.';
    for (const [id, turn] of this.active) {
      this.active.delete(id);
      for (const follow of turn.waiting ?? []) refuseFollowUp(follow.sink);
      turn.sink.event({
        kind: 'done',
        status: 'failed',
        ms: 0,
        error: { message: this.failure, fix: reconnect },
      });
    }
    // A broken installation must not relaunch forever. A completed request earns another attempt.
    if (!this.closed && !this.retried) {
      this.retried = true;
      this.recovering = setTimeout(() => {
        try {
          void this.worker;
          this.failure = '';
        } catch {
          // The manual reconnect action remains available.
        }
        this.update();
      }, 2000);
    }
    this.update();
  }
  async restart() {
    this.idle();
    clearTimeout(this.recovering);
    this.retried = false;
    this.changing = true;
    this.update();
    try {
      await this.engine?.close();
      this.engine = null;
      if (this.setup.reload) this.saved = await this.setup.reload();
      if (this.closed) return;
      void this.worker;
      this.failure = '';
    } finally {
      this.changing = false;
      this.update();
    }
  }
  async stop() {
    this.closed = true;
    this.refreshing?.abort();
    clearTimeout(this.recovering);
    for (const p of this.pending.values()) p.abort();
    for (const id of this.active.keys()) this.stopTurn(id);
    await this.engine?.close();
    this.engine = null;
  }
}
