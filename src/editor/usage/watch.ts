// What a session records of den-kit's use (events.ts lists the records, recorder.ts makes
// them): when recording begins and what is on screen then, each change to the work with what
// it added, removed and set, undo and redo, the AI's requests with their tool calls, the
// states of the audio, MIDI, the AI and the workspace, and, for each minute with input or
// sound, how much of both there was.
//
// A change the person makes is one record for one step of the history (src/work/history.ts):
// the moves of a drag are one `edit`, recorded when the drag can take no more, with one part
// for each thing it set. A change of the AI's is one `edit` for each tool call that lands,
// part of that call's record. What a code part moves by itself is only counted per minute.
import { watch } from 'vue';
import { isContent, typeOfPath } from '../../work/files.ts';
import { repeatedTarget, type Author, type Transaction } from '../../work/history.ts';
import { isStructural, type ResolvedOp } from '../../work/ops.ts';
import type { PatchDocument } from '../../work/schema.ts';
import type { RequestMoment } from '../../ai/requests.ts';
import type { KitSession } from '../session.ts';
import { OP_COUNTS, OTHER, inputWord, moduleWord, toolWord, type EventName } from './events.ts';
import type { Span, Usage } from './recorder.ts';

/** The peak level from which the output counts as sound (-60 dBFS). */
const SOUND_PEAK = 0.001;
/** How long `app.active` adds up for. */
const ACTIVE_MS = 60_000;

/** A record that is part of an `edit`. */
interface Part {
  name: EventName;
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

function partOf(op: ResolvedOp, typeOf: (node: string) => string | undefined): Part | null {
  switch (op.op) {
    case 'addNode':
      return { name: 'module.add', props: { module: moduleWord(op.node.type) } };
    case 'removeNode':
      return { name: 'module.remove', props: { module: moduleWord(op.node.type) } };
    case 'addElement':
      return { name: 'element.add', props: { kind: op.element.kind } };
    case 'removeElement':
      return { name: 'element.remove', props: { kind: op.element.kind } };
    case 'setValue': {
      const type = typeOf(op.node);
      return {
        name: 'value.set',
        props: { what: 'value', module: moduleWord(type), input: inputWord(type, op.port) },
      };
    }
    case 'setConfig': {
      const type = typeOf(op.node);
      return {
        name: 'value.set',
        props: { what: 'setting', module: moduleWord(type), input: inputWord(type, op.key) },
      };
    }
    case 'setFile':
      return op.path.startsWith('assets/') && !op.from && isContent(op.to)
        ? {
            name: 'asset.add',
            props: { kind: typeOfPath(op.path).as ?? OTHER, bytes: op.to.bytes },
          }
        : null;
    default:
      return null;
  }
}

export interface WatchOptions {
  /** Nothing was saved before this launch (the very first one). */
  first?: boolean;
  /** How often the output is checked for sound, and the window for being in front. */
  everyMs?: number;
}

/** Record what happens in the session. Returns a function that stops watching. */
export function watchUsage(
  session: KitSession,
  usage: Usage,
  options: WatchOptions = {},
): () => void {
  const everyMs = options.everyMs ?? 250;
  const stops: Array<() => unknown> = [];

  // ---- states, each recorded when it changes ---------------------------------------------
  const said = new Map<string, string>();
  const changed = (name: string, value: string) => {
    if (!usage.on.value || said.get(name) === value) return false;
    said.set(name, value);
    return true;
  };
  const view = () => {
    const { view, edit, full } = session.seeing.value;
    const editing = view === 'plugin' && edit;
    if (changed('view.show', `${view}:${editing}:${full}`))
      usage.event('view.show', { view, edit: editing, full });
  };
  const audio = () => {
    const state = session.engineState.value;
    if (changed('audio.state', state)) usage.event('audio.state', { state });
  };
  const midi = () => {
    const state = session.midiState.value;
    if (state === 'off') return;
    const inputs = state === 'on' ? session.midiInputs.value : undefined;
    if (changed('midi.state', `${state}:${inputs}`)) usage.event('midi.state', { state, inputs });
  };
  const workspace = () => {
    const state = session.pod?.state.value;
    if (state && changed('workspace.state', state)) usage.event('workspace.state', { state });
  };
  const ai = () => {
    const state = session.bridge?.status.value?.codex.state;
    if (state && changed('ai.state', state)) usage.event('ai.state', { state });
  };
  stops.push(
    watch(session.seeing, view, { flush: 'sync' }),
    watch(session.engineState, audio, { flush: 'sync' }),
    watch([session.midiState, session.midiInputs], midi, { flush: 'sync' }),
  );
  if (session.pod) stops.push(watch(session.pod.state, workspace, { flush: 'sync' }));
  if (session.bridge) stops.push(session.bridge.onStatus(ai));

  // ---- changes to the work ----------------------------------------------------------------
  let drag: Drag | null = null;
  let dragTimer: ReturnType<typeof setTimeout> | null = null;
  const record = (edit: Edit, by: 'person' | 'ai', place: Parameters<Usage['make']>[2] = {}) => {
    const seq = usage.make('edit', { by, ...edit.counts }, place);
    if (seq === null) return;
    for (const part of edit.parts) usage.make(part.name, part.props, { parent: seq, at: place.at });
  };
  const endDrag = () => {
    if (dragTimer) clearTimeout(dragTimer);
    dragTimer = null;
    const ended = drag;
    drag = null;
    if (!ended) return;
    record(ended, 'person', {
      seq: ended.seq,
      at: new Date(ended.began),
      ...(ended.last > ended.began ? { ms: ended.last - ended.began } : {}),
    });
  };
  const waitForDrag = () => {
    if (dragTimer) clearTimeout(dragTimer);
    // After this long the history starts a new step for the next move.
    dragTimer = setTimeout(endDrag, session.history.mergeWindowMs + 50);
  };
  const requests = new Map<string, Span<'ai.request'>>();
  const calls = new Map<string, Span<'ai.tool'>>();
  const callKey = (request: string, call: string) => `${request}\n${call}`;
  stops.push(
    session.onTransaction((tx, doc) => {
      if (!usage.on.value) return;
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
        record(edit, 'person');
        return;
      }
      // Someone else's change ends the drag's step in the history.
      endDrag();
      if (author.kind === 'part') usage.tally('part_moves', tx.ops.length);
      if (author.kind !== 'ai-llm') return;
      const edit: Edit = { counts: {}, parts: [] };
      gather(edit, tx, doc);
      const call =
        author.call === undefined ? undefined : calls.get(callKey(author.take, author.call));
      record(edit, 'ai', { parent: (call ?? requests.get(author.take))?.seq });
    }),
    session.onHistory((kind, tx) => {
      if (!usage.on.value) return;
      endDrag();
      // Undoing the start of another work brings the work before it back.
      if (tx.replaced) usage.workRestored(kind, tx.id);
      usage.event(kind, { by: who(tx.author), ...(tx.replaced ? { start: true } : {}) });
    }),
  );
  usage.onFlush(endDrag);

  // ---- the AI's requests and tool calls ---------------------------------------------------
  const asked = (moment: Extract<RequestMoment, { line: unknown }>) => ({
    via: moment.line.via,
    attached: moment.line.attached?.length ?? 0,
    sketch: !!moment.line.sketch,
  });
  if (session.requests)
    stops.push(
      session.requests.follow(moment => {
        switch (moment.kind) {
          case 'refused':
            usage.event('ai.request', { status: 'unavailable', ...asked(moment) });
            return;
          case 'started':
            requests.set(moment.request, usage.start('ai.request', asked(moment)));
            return;
          case 'added':
            usage.event('ai.add', asked(moment), {
              parent: moment.request === null ? null : requests.get(moment.request)?.seq,
            });
            return;
          case 'ended': {
            const status = moment.status;
            requests.get(moment.request)?.end({
              ...(status === 'applied' ||
              status === 'reply' ||
              status === 'stopped' ||
              status === 'failed'
                ? { status }
                : {}),
              agents: moment.agents,
              tools: moment.tools,
            });
            requests.delete(moment.request);
            return;
          }
          case 'tool':
            calls.set(
              callKey(moment.request, moment.call),
              usage.start(
                'ai.tool',
                { tool: toolWord(moment.tool), ...(moment.sub ? { sub: true } : {}) },
                { parent: requests.get(moment.request)?.seq },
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
  let minute = { clock: ticked, at: usage.now() };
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
  const endMinute = () => {
    const now = usage.clock();
    const sums = usage.takeTallies();
    if (sums.inputs || sums.notes || sums.sound_ms || sums.part_moves)
      usage.event('app.active', sums, { at: minute.at, ms: now - minute.clock });
    minute = { clock: now, at: usage.now() };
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
  usage.onFlush(why => {
    if (why === 'stop') endMinute();
  });

  // ---- recording begins (at launch, or when the person allows usage data) ------------------
  stops.push(
    watch(
      usage.on,
      on => {
        said.clear();
        requests.clear();
        calls.clear();
        if (dragTimer) clearTimeout(dragTimer);
        dragTimer = null;
        drag = null;
        if (!on) return;
        ticked = usage.clock();
        minute = { clock: ticked, at: usage.now() };
        usage.event('app.start', {
          ...(options.first ? { first: true } : {}),
          open_ms: usage.openMs(),
        });
        view();
        audio();
        midi();
        ai();
        workspace();
        usage.reportDropped();
      },
      { immediate: true, flush: 'sync' },
    ),
  );

  return () => {
    if (dragTimer) clearTimeout(dragTimer);
    for (const stop of stops) stop();
  };
}
