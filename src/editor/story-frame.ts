// What every story of den-kit's own screens shares (docs/development.md, Storybook): a session
// on a work that makes no sound, each part mounted on it with den-kit's fonts and styles, and a
// snapshot in each of den-kit's themes. .storybook/preview.ts applies the theme picked in the
// toolbar.
import { createApp, ref, type App, type VNode } from 'vue';
import { expect, waitFor } from 'storybook/test';
import { LlmController } from '../ai/llm.ts';
import { AiRequests } from '../ai/requests.ts';
import type { AI, AIState } from '../host/ai.ts';
import type { Environment } from '../host/availability.ts';
import type { Consent, ConsentState } from '../host/consent.ts';
import { absent } from '../host/part.ts';
// App.vue before the styles, as in start.ts: the components' styles come before the shell's.
import './App.vue';
import './styles.ts';
import { catalog } from '../sound/blocks/index.ts';
import type { AudioEngine } from '../sound/audio-engine.ts';
import type { WorkerLike } from '../sound/compile/compile-client.ts';
import type { Artifact } from '../sound/compile/protocol.ts';
import { THEMES as BASE_THEMES, type PatchDocument } from '../work/schema.ts';
import { starter } from '../work/starters.ts';
import { SESSION } from './context.ts';
import { KitSession } from './session.ts';
import { THEMES } from './theme.ts';

/**
 * The parameters of every story file of den-kit's own screens: a snapshot in each of den-kit's
 * themes, instead of each base theme of a plugin screen. Its meta also has the tags `editor`,
 * which runs its stories once in each of den-kit's themes (vite.config.ts), and `!autodocs`: a
 * docs page would show all its stories at once, and each screen takes the window and its keys.
 * Storybook reads tags only as written in the file, so each file writes them itself.
 */
export const editorParameters = {
  chromatic: {
    modes: {
      ...Object.fromEntries(BASE_THEMES.map(theme => [theme, { disable: true }])),
      ...Object.fromEntries(THEMES.map(theme => [theme.name, { editorTheme: theme.id }])),
    },
  },
};

/** Stories make no sound: every compile succeeds at once, with an empty sound that took 1.2 s. */
function silentCompiler(): WorkerLike {
  const worker: WorkerLike = {
    onmessage: null,
    onerror: null,
    postMessage(request) {
      const result: Artifact = {
        hash: request.hash,
        meta: {} as Artifact['meta'],
        moduleSource: '',
        wasm: new ArrayBuffer(0),
        processorName: '',
        sampleRate: 48000,
        compileMs: 1200,
      };
      queueMicrotask(() => worker.onmessage?.({ data: { id: request.id, result } }));
    },
    terminate() {},
  };
  return worker;
}

/**
 * Stories make no sound: the engine only keeps the held notes, so the keyboard shows them, and
 * gives scopes and meters nothing to draw.
 */
function silentEngine(running: boolean): AudioEngine {
  const engine = {
    running,
    heldNotes: [] as number[],
    outAnalyser: null,
    probeAnalysers: [],
    start: async () => running,
    dispose: async () => {},
    listen: () => async () => {},
    setParam() {},
    setAssets() {},
    setTestSignal() {},
    unload() {},
    noteOn(note: number) {
      engine.heldNotes = [...new Set([...engine.heldNotes, note])];
    },
    noteOff(note: number) {
      engine.heldNotes = engine.heldNotes.filter(n => n !== note);
    },
    panic() {
      engine.heldNotes = [];
    },
  };
  return engine as unknown as AudioEngine;
}

/**
 * The host's AI as the stories show it: online and signed in, worded for the people who use it
 * as in the desktop app. It sends no request.
 */
function storyAI(): AI {
  const unavailable = 'The AI does not answer in Storybook.';
  return {
    state: ref<AIState>({
      connection: 'online',
      runtime: {
        state: 'ok',
        model: 'Studio',
        plan: null,
        capabilities: { images: true, subAgents: 4, webSearch: false, conversations: 'while-open' },
      },
    }),
    start() {},
    stop() {},
    restart: () => false,
    screenCapture: absent(),
    access: absent(),
    settings: {
      info: async () => null,
      save: async () => {
        throw Error(unavailable);
      },
    },
    onLlm: () => () => {},
    llmStart: () => false,
    conversation: async () => null,
    llmSteer: () => false,
    llmStop: () => false,
    llmForget: async () => {
      throw Error(unavailable);
    },
    toolResult: () => false,
    telemetry() {},
    wording: {
      technical: false,
      unavailable: () => unavailable,
      failure: () => ({ message: unavailable }),
      stopped: () => unavailable,
      activity: () => null,
      retrying: message => message,
    },
  };
}

/** The ID that usage data carries in the stories. */
export const STORY_INSTALL = '3f2c8f8e-5b7a-4c1e-9d2a-6b0e4f1a7c55';
/** The receiver's privacy policy in the stories. */
export const STORY_POLICY = 'https://example.com/privacy';
/** The list of everything that is sent in the stories. */
export const STORY_LIST = 'https://example.com/usage-data';

/**
 * A host's Consent as the stories show it, from the answer `first`: it keeps the answer the
 * story gives while the story is shown, and sends nothing.
 */
export function storyConsent(
  first: ConsentState,
  host: Partial<Pick<Consent, 'kinds' | 'scope'>> = {},
): Consent {
  let state = first;
  const listeners = new Set<() => void>();
  const change = (next: ConsentState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  return {
    kinds: host.kinds ?? ['usage', 'crashes'],
    receiver: 'Example Studio',
    contact: 'privacy@example.com',
    policy: STORY_POLICY,
    list: STORY_LIST,
    scope: host.scope ?? 'install',
    state: async () => state,
    set: async choice =>
      change({
        is: 'answered',
        of: state.is === 'answered' ? state.of : 'device',
        usage: choice.usage ? { install: STORY_INSTALL } : null,
        crashes: choice.crashes,
        untold: [],
      }),
    applyLocalOff: async () => {
      if (state.is === 'answered') change({ ...state, localOff: undefined });
    },
    told: async () => {
      if (state.is === 'answered') change({ ...state, untold: [], unconfirmed: false });
    },
    onChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    run: async () => null,
    record() {},
  };
}

/** `session` with the AI, its requests and the controller wired in as start.ts wires the host's. */
export function withAI(session: KitSession): KitSession {
  const ai = storyAI();
  session.bridge = ai;
  session.requests = new AiRequests(session);
  session.llm = new LlmController(session, session.requests, ai);
  return session;
}

/**
 * A session on `doc` (the Bass starter unless given), with no storage and no sound. `where` says what its
 * features are checked against, and whether its engine says that it runs (it stays silent).
 */
export function storySession(
  doc: PatchDocument = starter('bass', catalog),
  where: { environment?: Environment; running?: boolean } = {},
): KitSession {
  const session = new KitSession({
    storage: null,
    createWorker: () => silentCompiler() as unknown as Worker,
    engine: silentEngine(where.running ?? false),
    environment: where.environment,
  });
  // Keep the session's own work ID so stories using the same starter do not contend for its lock.
  session.replace({ ...doc, id: session.doc.value.id }, 'Story', false);
  return session;
}

/**
 * Waits until the Sound view in `canvas` has fitted its modules and cables in view, which it does
 * once they are drawn with the theme's fonts.
 */
export async function patchDrawn(canvas: HTMLElement) {
  await waitFor(
    () => {
      const pane = canvas.querySelector<HTMLElement>('.vue-flow__transformationpane');
      expect(pane?.style.transform).toMatch(/^translate\(/);
      expect(pane?.style.transform).not.toBe('translate(0px, 0px) scale(1)');
      expect(canvas.querySelector('.vue-flow__edge')).not.toBeNull();
    },
    { timeout: 5000 },
  );
}

/** Mounts its Vue tree while it is in the page, so a story that goes away unmounts its part. */
export class StoryPart extends HTMLElement {
  session: KitSession | null = null;
  view: (() => VNode) | null = null;
  private app: App | null = null;
  connectedCallback() {
    if (this.app || !this.session || !this.view) return;
    this.app = createApp({ render: this.view });
    this.app.provide(SESSION, this.session);
    this.app.mount(this);
  }
  disconnectedCallback() {
    this.app?.unmount();
    this.app = null;
  }
}
if (!customElements.get('story-part')) customElements.define('story-part', StoryPart);

/**
 * A part of den-kit's screens on `session`, which it reads the way App.vue provides it, in a box
 * of `style` (the whole window unless given).
 */
export function mount(
  session: KitSession,
  view: () => VNode,
  style = 'display:block;height:100vh',
): HTMLElement {
  const part = document.createElement('story-part') as StoryPart;
  part.session = session;
  part.view = view;
  part.style.cssText = style;
  return part;
}
