// What a session records of den-kit's use by watching it (catalog.ts lists the records,
// recorder.ts makes them): when a run begins and what is on screen then, each change to the
// work with what it added, removed and set, undo and redo, the AI's requests with their tool
// calls, the states of MIDI, the AI, the code tools and updates, the counts of a work when it
// is closed after a change, and, for each minute with input or sound, how much of both there
// was. What happens at one place in den-kit's code is recorded there instead (a compile, an
// import, a share): those call `session.usage`.
//
// A change the person makes is one record for one step of the history (src/work/history.ts):
// the moves of a drag are one `edit`, recorded when the drag can take no more, with one part
// for each thing it set. A change of the AI's is one `edit` for each tool call that lands,
// part of that call's record. What a code part moves by itself is only counted per minute.
import { watch } from 'vue';
import type { AIState } from '../../host/ai.ts';
import type { UpdateStatus } from '../../host/index.ts';
import type { RequestMoment } from '../../ai/requests.ts';
import { ASSETS, isContent, typeOfPath } from '../../work/files.ts';
import { holdsButton, repeatedTarget, type Author, type Transaction } from '../../work/history.ts';
import { isStructural, type ResolvedOp } from '../../work/ops.ts';
import type { PatchDocument } from '../../work/schema.ts';
import type { PodStatus } from '../../workspace/pod-session.ts';
import type { KitSession } from '../session.ts';
import { theme } from '../theme.ts';
import {
  OP_COUNTS,
  OTHER,
  RECORDS,
  inputWord,
  moduleWord,
  toolWord,
  type Props,
  type RecordName,
} from './catalog.ts';
import { aiChoice, audioFacts } from './facts.ts';
import type { Place, Span, Usage } from './recorder.ts';

/** The peak level from which the output counts as sound (-60 dBFS). */
const SOUND_PEAK = 0.001;
/** How long `app.active` adds up for. */
const ACTIVE_MS = 60_000;
/** How long after a run begins `app.state` is made: what starts with den-kit has settled by then. */
const SETTLE_MS = 10_000;

/** A record that is part of an `edit`. */
interface Part {
  name: RecordName;
  props: Record<string, unknown>;
}
interface Edit {
  counts: Record<string, number>;
  parts: Part[];
}
/** The person's drag while it may still go on: one step of the history. */
interface Drag extends Edit {
  step: string;
  seq: number;
  began: number;
  last: number;
  /** What it has set already (each thing is recorded once). */
  seen: Set<string>;
}

const who = (author: Author) =>
  author.kind === 'human'
    ? 'person'
    : author.kind === 'ai-llm'
      ? 'ai'
      : author.kind === 'part'
        ? 'part'
        : OTHER;

/** What an operation adds to the record of its edit: the count of its kind, and for some a part of their own. */
function gather(edit: Edit, tx: Transaction, doc: PatchDocument, seen?: Set<string>) {
  // A module added or removed in the same change is not in `doc` when its values are read.
  const types = new Map<string, string>();
  for (const op of tx.ops)
    if (op.op === 'addNode' || op.op === 'removeNode') types.set(op.node.id, op.node.type);
  const typeOf = (node: string) => doc.nodes[node]?.type ?? types.get(node);
  for (const op of tx.ops) {
    const target = seen && repeatedTarget(op);
    if (target) {
      if (seen.has(target)) continue;
      seen.add(target);
    }
    const count = OP_COUNTS[op.op];
    edit.counts[count] = (edit.counts[count] ?? 0) + 1;
    const part = partOf(op, typeOf);
    if (part) edit.parts.push(part);
  }
}

const ASSET_KINDS: readonly string[] = RECORDS['asset.add'].kind;

function partOf(op: ResolvedOp, typeOf: (node: string) => string | undefined): Part | null {
  switch (op.op) {
    case 'addNode':
      return { name: 'module.add', props: { type: moduleWord(op.node.type) } };
    case 'removeNode':
      return { name: 'module.remove', props: { type: moduleWord(op.node.type) } };
    case 'addElement':
      return { name: 'element.add', props: { kind: op.element.kind } };
    case 'removeElement':
      return { name: 'element.remove', props: { kind: op.element.kind } };
    case 'setValue': {
      const type = typeOf(op.node);
      return {
        name: 'value.set',
        props: { what: 'value', type: moduleWord(type), input: inputWord(type, op.port) },
      };
    }
    case 'setConfig': {
      const type = typeOf(op.node);
      return {
        name: 'value.set',
        props: { what: 'setting', type: moduleWord(type), input: inputWord(type, op.key) },
      };
    }
    case 'setFile': {
      if (!op.path.startsWith(ASSETS) || op.from || !isContent(op.to)) return null;
      const kind = typeOfPath(op.path).as ?? OTHER;
      return {
        name: 'asset.add',
        props: { kind: ASSET_KINDS.includes(kind) ? kind : OTHER, bytes: op.to.bytes },
      };
    }
    default:
      return null;
  }
}

const aiStateWord = (state: AIState) =>
  state.connection === 'online' ? state.runtime.state : state.connection;

const REQUEST_ERRORS: readonly string[] = RECORDS['ai.request'].error;
type RequestError = (typeof RECORDS)['ai.request']['error'][number];
const errorWord = (code: string | undefined): RequestError =>
  (code !== undefined && REQUEST_ERRORS.includes(code) ? code : OTHER) as RequestError;

type Pod = { is: 'off' | 'unavailable' | 'failed' | 'ready' };
const settled = (status: PodStatus): status is PodStatus & Pod =>
  status.is === 'off' ||
  status.is === 'unavailable' ||
  status.is === 'failed' ||
  status.is === 'ready';

/** Chromium's count of the times the sound ran dry, and for how long. */
interface PlaybackStats {
  underrunEvents?: number;
  underrunDuration?: number;
}

export interface WatchOptions {
  /** What `app.start` says of this launch of den-kit. Where the person came from is said only in an install's first run. */
  launch: Props<'app.start'>;
  /** Whether crash reports are on, for `app.state`. */
  crashes?: () => Promise<boolean | undefined>;
  /** How often the output is checked for sound, and the window for being in front. */
  everyMs?: number;
  settleMs?: number;
}

/** Record what happens in the session. Returns a function that stops watching. */
export function watchUsage(session: KitSession, usage: Usage, options: WatchOptions): () => void {
  const everyMs = options.everyMs ?? 250;
  const stops: Array<() => unknown> = [];
  /** Counted up when a run begins or ends: what was asked for one run is not recorded into another. */
  let runs = 0;
  const later = <T>(asked: Promise<T>, then: (value: T) => void) => {
    const run = runs;
    void asked.then(
      value => {
        if (run === runs) then(value);
      },
      () => undefined,
    );
  };

  // ---- states, each recorded when it changes ---------------------------------------------
  const said = new Map<string, string>();
  const changed = (name: string, value: string) => {
    if (!usage.on.value || said.get(name) === value) return false;
    said.set(name, value);
    return true;
  };
  const view = () => {
    const { view, edit, full } = session.seeing.value;
    const editing = view === 'ui' && edit;
    if (!changed('view.show', `${view}:${editing}:${full}`)) return;
    // A minute is of one view.
    if (view !== minute.view) endMinute();
    usage.event('view.show', { view, edit: editing, full });
  };
  const start = () => {
    const shown = session.startShown.value;
    // Each time the start screen opens is recorded.
    if (!shown) said.delete('start.show');
    else if (changed('start.show', String(shown.first)))
      usage.event('start.show', { first: shown.first });
  };
  const audio = () => {
    const state = session.engineState.value;
    if (changed('audio.state', state))
      usage.event(
        'audio.state',
        audioFacts(state, session.engine.ctx, session.engineFailure.value),
      );
  };
  const midi = () => {
    const state = session.midiState.value;
    if (state === 'off') return;
    const inputs = state === 'on' ? session.midiInputs.value : undefined;
    if (changed('midi.state', `${state}:${inputs}`)) usage.event('midi.state', { state, inputs });
  };
  const ai = () => {
    const bridge = session.bridge;
    if (!bridge) return;
    const state = aiStateWord(bridge.state.value);
    if (!changed('ai.state', state)) return;
    const at = usage.now();
    later(aiChoice(bridge), ({ kind, route }) =>
      usage.event('ai.state', { state, kind, route }, { at }),
    );
  };
  // The code tools: one record each time they come to rest, with how long each step of starting took.
  let podWas: PodStatus['is'] = 'off';
  let podCrashes = 0;
  const workspace = () => {
    const pod = session.pod;
    if (!pod) return;
    const status = pod.status.value;
    const before = podWas;
    podWas = status.is;
    if (before === 'ready' && status.is === 'starting') podCrashes++;
    if (!settled(status)) {
      // Coming to rest again in the same state is recorded again.
      said.delete('workspace.state');
      return;
    }
    // Tools that were never started say nothing.
    if (status.is === 'off' && before === 'off') return;
    if (!changed('workspace.state', status.is)) return;
    const { bootMs, syncMs, installMs, builderMs } = pod.timings.value;
    usage.event('workspace.state', {
      state: status.is,
      boot_ms: bootMs,
      sync_ms: syncMs,
      install_ms: installMs,
      builder_ms: builderMs,
      crashes: podCrashes || undefined,
      ...(status.is === 'failed' &&
      (before === 'booting' ||
        before === 'syncing' ||
        before === 'installing' ||
        before === 'starting')
        ? { reason: before }
        : {}),
    });
  };
  const app = session.feature('app');
  let updateWas: UpdateStatus['state'] | null = null;
  const update = () => {
    if (app.is !== 'available') return;
    later(app.lifecycle.info(), ({ update }) => {
      const before = updateWas;
      updateWas = update.state;
      const state = update.state;
      if (
        state !== 'current' &&
        state !== 'downloading' &&
        state !== 'ready' &&
        state !== 'error' &&
        state !== 'move'
      )
        return;
      if (!changed('update.state', state)) return;
      usage.event('update.state', {
        state,
        ...(state === 'error'
          ? { reason: before === 'downloading' || before === 'preparing' ? 'download' : 'check' }
          : {}),
      });
    });
  };
  stops.push(
    watch(session.seeing, view, { flush: 'sync' }),
    watch(session.startShown, start, { flush: 'sync' }),
    watch(session.engineState, audio, { flush: 'sync' }),
    watch([session.midiState, session.midiInputs], midi, { flush: 'sync' }),
  );
  if (session.pod) stops.push(watch(session.pod.status, workspace, { flush: 'sync' }));
  if (session.bridge) stops.push(watch(session.bridge.state, ai, { flush: 'sync' }));
  if (app.is === 'available') stops.push(app.lifecycle.onUpdate(update));

  // ---- changes to the work ----------------------------------------------------------------
  let drag: Drag | null = null;
  let dragTimer: ReturnType<typeof setTimeout> | null = null;
  /** The open work changed since it was opened, or since its counts were last recorded as it closed. */
  let workChanged = false;
  const record = (edit: Edit, by: 'person' | 'ai', step: string, place: Place = {}) => {
    const seq = usage.make('edit', { by, ...edit.counts }, place);
    if (seq === null) return;
    usage.stepRecorded(step, seq);
    for (const part of edit.parts) usage.make(part.name, part.props, { parent: seq, at: place.at });
  };
  const endDrag = () => {
    if (dragTimer) clearTimeout(dragTimer);
    dragTimer = null;
    const ended = drag;
    drag = null;
    if (!ended) return;
    record(ended, 'person', ended.step, {
      seq: ended.seq,
      at: ended.began,
      ...(ended.last > ended.began ? { ms: ended.last - ended.began } : {}),
    });
  };
  const waitForDrag = () => {
    if (dragTimer) clearTimeout(dragTimer);
    const step = session.history.peek();
    dragTimer =
      step && holdsButton(step, session.doc.value.nodes)
        ? null
        : setTimeout(endDrag, session.history.mergeWindowMs + 50);
  };
  const requests = new Map<
    string,
    { span: Span<'ai.request'>; choice: ReturnType<typeof aiChoice> }
  >();
  const calls = new Map<string, Span<'ai.tool'>>();
  const callKey = (request: string, call: string) => `${request}\n${call}`;
  stops.push(
    session.onTransaction((tx, doc) => {
      if (!usage.on.value) return;
      workChanged = true;
      const author = tx.author;
      if (author.kind === 'human') {
        const step = session.history.peek();
        if (drag && step?.id === drag.step && step.id !== tx.id) {
          gather(drag, tx, doc, drag.seen);
          drag.last = tx.at;
          waitForDrag();
          return;
        }
        endDrag();
        // A press may end after an intervening edit or a flush recorded its step.
        if (step && step.id !== tx.id && usage.recordOfStep(step.id) !== undefined) return;
        const seq = tx.gesture && !tx.ops.some(isStructural) ? usage.reserve() : null;
        if (seq !== null) {
          drag = {
            step: tx.id,
            seq,
            began: tx.at,
            last: tx.at,
            seen: new Set(),
            counts: {},
            parts: [],
          };
          gather(drag, tx, doc, drag.seen);
          waitForDrag();
          return;
        }
        const edit: Edit = { counts: {}, parts: [] };
        gather(edit, tx, doc);
        record(edit, 'person', tx.id);
        return;
      }
      endDrag();
      if (author.kind === 'part') usage.tally('part_sets', tx.ops.length);
      if (author.kind !== 'ai-llm') return;
      const edit: Edit = { counts: {}, parts: [] };
      gather(edit, tx, doc);
      const call =
        author.call === undefined ? undefined : calls.get(callKey(author.take, author.call));
      record(edit, 'ai', tx.id, { parent: (call ?? requests.get(author.take)?.span)?.seq });
    }),
    session.onHistory((kind, tx) => {
      if (!usage.on.value) return;
      endDrag();
      // Undoing or redoing the start of another work opens the work on the step's other side, as it was.
      if (!(tx.replaced && tx.author.kind === 'human')) workChanged = true;
      usage.event(kind, {
        by: who(tx.author),
        age_ms: Math.max(0, usage.now() - tx.at),
        of: usage.recordOfStep(tx.id),
      });
    }),
  );
  usage.onFlush(endDrag);

  // ---- the AI's requests and tool calls ---------------------------------------------------
  const asked = (line: Extract<RequestMoment, { line: unknown }>['line']) => ({
    attachments: line.attached?.length ?? 0,
    sketch: !!line.sketch,
    screen: session.screen.state.value.is === 'on',
  });
  if (session.requests)
    stops.push(
      session.requests.follow(moment => {
        switch (moment.kind) {
          case 'refused':
            usage.event('ai.request', {
              result: 'failed',
              error: 'unavailable',
              ...asked(moment.line),
            });
            return;
          case 'started':
            requests.set(moment.request, {
              span: usage.start('ai.request', asked(moment.line)),
              choice: aiChoice(session.bridge),
            });
            return;
          case 'added':
            usage.event('ai.add', asked(moment.line), {
              parent: moment.request === null ? null : requests.get(moment.request)?.span.seq,
            });
            return;
          case 'ended': {
            const request = requests.get(moment.request);
            requests.delete(moment.request);
            if (!request) return;
            const { status } = moment;
            const result =
              status === 'applied' ||
              status === 'nothing' ||
              status === 'reply' ||
              status === 'stopped' ||
              status === 'failed'
                ? status
                : undefined;
            const ended: Props<'ai.request'> = {
              result,
              agents: moment.agents,
              tools: moment.tools,
              first_change_ms: moment.firstChangeMs ?? undefined,
              tokens_in: moment.tokens?.input,
              tokens_cached: moment.tokens?.cached,
              tokens_out: moment.tokens?.output,
              tokens_reasoning: moment.tokens?.reasoning,
              window_pct:
                moment.windowPercent === null
                  ? undefined
                  : Math.floor(moment.windowPercent / 10) * 10,
              fresh: moment.fresh,
              ...(status === 'failed' ? { error: errorWord(moment.error) } : {}),
            };
            // What was chosen when it began was asked for then, and is known by now.
            void request.choice.then(
              choice => request.span.end({ ...ended, ...choice }),
              () => request.span.end(ended),
            );
            return;
          }
          case 'tool':
            calls.set(
              callKey(moment.request, moment.call),
              usage.start(
                'ai.tool',
                { tool: toolWord(moment.tool), sub: moment.sub },
                { parent: requests.get(moment.request)?.span.seq },
              ),
            );
            return;
          case 'tool.done': {
            const key = callKey(moment.request, moment.call);
            calls.get(key)?.end({ ok: moment.ok });
            calls.delete(key);
            return;
          }
        }
      }),
    );

  // ---- each minute with input or sound ---------------------------------------------------
  let ticked = usage.clock();
  let minute = { clock: ticked, at: usage.now(), view: session.seeing.value.view };
  let samples = new Float32Array(0);
  const sounding = () => {
    const output = session.engine.outAnalyser;
    if (session.engineState.value !== 'running' || !output) return false;
    if (samples.length !== output.fftSize) samples = new Float32Array(output.fftSize);
    output.getFloatTimeDomainData(samples);
    return samples.some(x => Math.abs(x) >= SOUND_PEAK);
  };
  const inFront = () =>
    typeof document !== 'undefined' &&
    document.visibilityState === 'visible' &&
    document.hasFocus();
  // The times the sound ran dry, as the browser counts them for the audio that runs.
  let dry: { ctx: unknown; events: number; seconds: number } | null = null;
  const underruns = () => {
    const ctx = session.engine.ctx as (AudioContext & { playbackStats?: PlaybackStats }) | null;
    const stats = ctx?.playbackStats;
    const events = stats?.underrunEvents;
    const seconds = stats?.underrunDuration;
    if (typeof events !== 'number' || typeof seconds !== 'number') {
      dry = null;
      return;
    }
    if (dry?.ctx === ctx) {
      usage.tally('underruns', Math.max(0, events - dry.events));
      usage.tally('underrun_ms', Math.max(0, (seconds - dry.seconds) * 1000));
    }
    dry = { ctx, events, seconds };
  };
  const endMinute = () => {
    const now = usage.clock();
    underruns();
    const sums = usage.takeTallies();
    const quiet =
      !sums.inputs &&
      !sums.notes_screen &&
      !sums.notes_keys &&
      !sums.notes_midi &&
      !sums.sound_ms &&
      !sums.part_sets;
    if (!quiet)
      usage.event(
        'app.active',
        { view: minute.view, ...sums },
        { at: minute.at, ms: now - minute.clock },
      );
    minute = { clock: now, at: usage.now(), view: session.seeing.value.view };
  };
  const listen = setInterval(() => {
    const now = usage.clock();
    // A timer that was held up (a sleeping computer) does not count as time in front or with sound.
    const passed = Math.min(now - ticked, everyMs * 2);
    ticked = now;
    if (!usage.on.value) return;
    if (inFront()) usage.tally('front_ms', passed);
    if (sounding()) usage.tally('sound_ms', passed);
    if (now - minute.clock >= ACTIVE_MS) endMinute();
  }, everyMs);
  stops.push(() => clearInterval(listen));
  if (typeof window !== 'undefined') {
    const input = (event: Event) => {
      if (!(event as KeyboardEvent).repeat) usage.tally('inputs');
    };
    window.addEventListener('pointerdown', input, { capture: true, passive: true });
    window.addEventListener('keydown', input, { capture: true, passive: true });
    stops.push(() => {
      window.removeEventListener('pointerdown', input, { capture: true });
      window.removeEventListener('keydown', input, { capture: true });
    });
  }
  if (typeof PerformanceObserver !== 'undefined') {
    try {
      const long = new PerformanceObserver(list => {
        for (const task of list.getEntries()) {
          usage.tally('long_tasks');
          usage.tally('long_ms', task.duration);
        }
      });
      long.observe({ type: 'longtask' });
      stops.push(() => long.disconnect());
    } catch {
      /* this browser does not report long tasks */
    }
  }
  if (session.codeParts) {
    const refused = session.codeParts.refused;
    stops.push(
      watch(
        refused,
        (now, before) => usage.tally('blocked', Math.max(0, now.length - before.length)),
        { flush: 'sync' },
      ),
    );
  }
  // Each minute is of one work.
  usage.onFlush(endMinute);
  // A work that was changed says what it holds when it is closed.
  usage.onFlush(() => {
    if (!workChanged) return;
    workChanged = false;
    usage.workState(session.doc.value);
  });

  // ---- what is chosen and on screen, once in a run ------------------------------------------
  let settle: ReturnType<typeof setTimeout> | null = null;
  /** What `app.state` says without asking, while what it asks for is on its way. */
  let asking: { at: number; fixed: Props<'app.state'> } | null = null;
  const appState = () => {
    if (settle) clearTimeout(settle);
    settle = null;
    const at = usage.now();
    const bridge = session.bridge;
    const state = bridge?.state.value;
    const panels = session.panelsOpen?.();
    const fixed: Props<'app.state'> = {
      theme: theme.value.id,
      clip: session.output.value.clip,
      mute: session.output.value.mute,
      ...(state ? { ai_ready: state.connection === 'online' && state.runtime.state === 'ok' } : {}),
      midi: session.midiState.value,
      ...(typeof window === 'undefined'
        ? {}
        : {
            width: Math.floor(window.innerWidth / 100) * 100,
            height: Math.floor(window.innerHeight / 100) * 100,
            touch: window.matchMedia?.('(pointer: coarse)').matches,
          }),
      inspector: panels?.inspector,
      ai_panel: panels?.ai,
    };
    const persisted =
      typeof navigator !== 'undefined' && navigator.storage?.persisted
        ? navigator.storage.persisted().catch(() => undefined)
        : Promise.resolve(undefined);
    const crashes = options.crashes?.().catch(() => undefined) ?? Promise.resolve(undefined);
    const mine = (asking = { at, fixed });
    later(Promise.all([aiChoice(bridge), persisted, crashes]), ([choice, kept, reports]) => {
      if (asking !== mine) return;
      asking = null;
      usage.event(
        'app.state',
        {
          ...fixed,
          ai_kind: choice.kind,
          ai_route: choice.route,
          ai_model: choice.model,
          ai_effort: choice.effort,
          ai_speed: choice.speed,
          crashes: reports,
          persisted: kept,
        },
        { at },
      );
    });
  };
  usage.onFlush(closing => {
    // den-kit closes, or another work opens, before things settled: what is known now is said.
    if (settle) appState();
    // den-kit closes before what was asked for came: the record goes without it.
    if (closing && asking) {
      usage.event('app.state', asking.fixed, { at: asking.at });
      asking = null;
    }
  });

  // ---- a run begins (at launch, or when the person allows usage data) and ends ---------------
  stops.push(
    watch(
      usage.on,
      on => {
        runs++;
        said.clear();
        requests.clear();
        calls.clear();
        if (dragTimer) clearTimeout(dragTimer);
        dragTimer = null;
        drag = null;
        if (settle) clearTimeout(settle);
        settle = null;
        asking = null;
        workChanged = false;
        dry = null;
        if (!on) return;
        ticked = usage.clock();
        minute = { clock: ticked, at: usage.now(), view: session.seeing.value.view };
        usage.event('app.start', {
          ...options.launch,
          from: usage.began ? options.launch.from : undefined,
        });
        view();
        start();
        audio();
        midi();
        ai();
        workspace();
        update();
        settle = setTimeout(appState, options.settleMs ?? SETTLE_MS);
      },
      { immediate: true, flush: 'sync' },
    ),
  );

  return () => {
    if (dragTimer) clearTimeout(dragTimer);
    if (settle) clearTimeout(settle);
    for (const stop of stops) stop();
  };
}
