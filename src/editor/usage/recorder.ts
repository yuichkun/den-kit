// Usage makes den-kit's usage records (catalog.ts lists them) and hands each to the host's
// Consent, only while the person allows usage data: nothing is recorded before that. A record
// is a moment (event) or something that takes time (start, then end: one record, made when it
// ends). Each has its number within the run and the random ID of the work it happened in. That
// ID is made here for each work the person starts and kept beside the editor's records, not in
// the work or its files, so it says nothing about a work that is exported or shared. A run ends
// when usage data is turned off or the host gives another install ID, and the next one starts
// with new IDs, so the two cannot be told to be of the same person. Whatever goes wrong here
// loses only the record: den-kit goes on.
import { ref } from 'vue';
import {
  CONSENT_VERSION,
  type Consent,
  type UsageBegan,
  type UsageRun,
} from '../../host/consent.ts';
import { UUID, type UsageRecord } from '../../host/usage.ts';
import type { PatchDocument } from '../../work/schema.ts';
import { RECORD_PREFIX, type StorageLike } from '../session.ts';
import { fit, type Props, type RecordName } from './catalog.ts';
import { workFacts } from './facts.ts';

/** The install and the random ID of the open work, as usage records name it. */
export const USAGE_WORK_KEY = `${RECORD_PREFIX}usage-work`;
/** How many steps of the history `undo` and `redo` can name the record of. */
const MAX_STEPS = 500;

/** What `app.active` adds up. */
const TALLIES = [
  'front_ms',
  'inputs',
  'notes_screen',
  'notes_keys',
  'notes_midi',
  'sound_ms',
  'part_sets',
  'blocked',
  'underruns',
  'underrun_ms',
  'long_tasks',
  'long_ms',
] as const satisfies readonly (keyof Props<'app.active'>)[];
export type Tally = (typeof TALLIES)[number];
const noTallies = () => Object.fromEntries(TALLIES.map(key => [key, 0])) as Record<Tally, number>;

/** Where a record belongs, when that is not "now, by itself". */
export interface Place {
  /** The number of the record it is part of. */
  parent?: number | null;
  /** When it happened (milliseconds since 1970), and how long it took. */
  at?: number;
  ms?: number;
  /** A number taken earlier with reserve(). */
  seq?: number;
}

/** Something that takes time: its record is made when it ends. */
export interface Span<N extends RecordName = RecordName> {
  /** Its number, for the records that are part of it; null when nothing is recorded. */
  readonly seq: number | null;
  end(props?: Props<N>): void;
}
const NO_SPAN: Span<never> = { seq: null, end: () => undefined };

export interface UsageOptions {
  now?: () => number;
  /** Milliseconds that only go forward, for how long things take. */
  clock?: () => number;
  uuid?: () => string;
}

export class Usage {
  /** Records are made: the person allows usage data, and a run has begun. */
  readonly on = ref(false);
  /** Records that were not made because a value did not fit what the record may hold. */
  refused = 0;
  readonly now: () => number;
  readonly clock: () => number;
  private readonly consent: Pick<Consent, 'record'>;
  private readonly records: StorageLike | null;
  private readonly uuid: () => string;
  private readonly opened: number;
  private run: UsageRun | null = null;
  private next = 0;
  private work: string | null = null;
  /** The work before and after each start of another work, by the step of the history that made it. */
  private swaps = new Map<string, { before: string | null; after: string }>();
  /** The record of each step of the history, for the undo and redo that name it. */
  private steps = new Map<string, number>();
  /** The step that started the open work, until a record says how it was started. */
  private startStep: string | null = null;
  private tallies = noTallies();
  private open = new Set<() => void>();
  private flushers: Array<(closing: boolean) => void> = [];
  private stopped = false;

  constructor(
    consent: Pick<Consent, 'record'>,
    records: StorageLike | null,
    options: UsageOptions = {},
  ) {
    this.consent = consent;
    this.records = records;
    this.now = options.now ?? (() => Date.now());
    this.clock = options.clock ?? (() => performance.now());
    this.uuid = options.uuid ?? (() => crypto.randomUUID());
    this.opened = this.clock();
  }

  /** A run begins: records are made from now on. */
  begin(run: UsageRun) {
    if (this.stopped) return;
    this.end();
    this.run = run;
    this.next = 0;
    // The open work keeps its ID from one launch to the next, but not from one install to another.
    const [of, kept] = (this.read(USAGE_WORK_KEY) ?? '').split(' ');
    this.keepWork(of === run.install && kept && UUID.test(kept) ? kept : this.uuid());
    this.tallies = noTallies();
    this.on.value = true;
    if (run.began) this.event('consent.set', { where: run.began, version: CONSENT_VERSION });
    if (run.lost.dropped || run.lost.invalid || run.lost.off) this.event('usage.lost', run.lost);
  }

  /** The run ends without a last record: usage data was turned off, or the install's ID changed. Its IDs are forgotten. */
  end() {
    if (!this.run) return;
    this.on.value = false;
    this.run = null;
    this.work = null;
    this.swaps.clear();
    this.steps.clear();
    this.startStep = null;
    this.open.clear();
    this.forgetWork();
  }

  /**
   * There is no install: the run ends, and the ID an earlier launch kept for the open work is forgotten, also
   * when no run began in this one.
   */
  forget() {
    this.end();
    this.forgetWork();
  }

  /** How the install of this run came to send usage data, in its first run; null in the later ones and while nothing is recorded. */
  get began(): UsageBegan | null {
    return this.run?.began ?? null;
  }

  /** How long den-kit has been open, in milliseconds. */
  openMs(): number {
    return this.clock() - this.opened;
  }

  /** For a record made when something ends: call the result then, for when it began and how long it took. */
  timed(): () => Place {
    const at = this.now();
    const began = this.clock();
    return () => ({ at, ms: this.clock() - began });
  }

  /** A number for a record that goes out later (a drag is recorded when it ends, as begun when it began). */
  reserve(): number | null {
    return this.on.value ? this.next++ : null;
  }

  /** Something happened. Returns the record's number, or null when none was made. */
  event<N extends RecordName>(name: N, props: Props<N> = {}, place: Place = {}): number | null {
    return this.make(name, props, place);
  }

  /** The same for a name and values put together while running (the parts of an edit). */
  make(name: string, props: Readonly<Record<string, unknown>>, place: Place = {}): number | null {
    const run = this.run;
    if (!run || !this.on.value) return null;
    // A record the receiver has stopped is not made, and takes no number.
    if (place.seq === undefined && run.off.includes(name)) return null;
    const fitted = fit(name, props);
    if (!fitted) {
      this.refused++;
      return null;
    }
    const seq = place.seq ?? this.next++;
    const record: UsageRecord = {
      seq,
      at: Math.max(0, Math.round(place.at ?? this.now())),
      ...(place.ms === undefined ? {} : { ms: Math.max(0, Math.round(place.ms)) }),
      name,
      ...(this.work ? { work: this.work } : {}),
      ...(place.parent == null || place.parent >= seq ? {} : { parent: place.parent }),
      ...(Object.keys(fitted).length ? { props: fitted } : {}),
    };
    try {
      this.consent.record(run.id, record);
    } catch {
      /* the record is lost */
    }
    return seq;
  }

  /**
   * Something began. Its record is made when it ends, as begun now, with how long it took and what `end`
   * adds; when den-kit closes first, it is made then, as it stands.
   */
  start<N extends RecordName>(
    name: N,
    props: Props<N> = {},
    place: Pick<Place, 'parent'> = {},
  ): Span<N> {
    const run = this.run;
    if (!run || !this.on.value || run.off.includes(name)) return NO_SPAN;
    const seq = this.next++;
    const at = this.now();
    const began = this.clock();
    const finish = (more: Props<N> = {}) => {
      if (!this.open.delete(close) || this.run !== run) return;
      this.make(
        name,
        { ...props, ...more },
        { seq, at, ms: this.clock() - began, parent: place.parent },
      );
    };
    const close = () => finish();
    this.open.add(close);
    return { seq, end: finish };
  }

  /** The counts of a work, as a `work.state` record with a part for each module type and each kind of screen element in it. */
  workState(doc: PatchDocument, place: Place = {}): number | null {
    const facts = workFacts(doc);
    const seq = this.event('work.state', facts.state, place);
    if (seq === null) return null;
    for (const each of facts.modules) this.event('work.module', each, { parent: seq });
    for (const each of facts.elements) this.event('work.element', each, { parent: seq });
    return seq;
  }

  /** Add to what `app.active` adds up. */
  tally(what: Tally, amount = 1) {
    if (this.on.value) this.tallies[what] += amount;
  }
  /** What was added up since the last time, which starts from nothing again. */
  takeTallies(): Record<Tally, number> {
    const taken = this.tallies;
    this.tallies = noTallies();
    return taken;
  }

  /** The record of a step of the history, for the undo and redo that name it. */
  stepRecorded(tx: string, seq: number | null) {
    if (seq === null || !this.on.value) return;
    this.steps.set(tx, seq);
    if (this.steps.size > MAX_STEPS) this.steps.delete(this.steps.keys().next().value!);
  }
  recordOfStep(tx: string): number | undefined {
    return this.steps.get(tx);
  }

  /** The person starts another work in place of the open one, as the step `tx` of the history. Call it while the open work is still there. */
  workReplaced(tx: string) {
    if (!this.on.value) return;
    this.flush();
    const after = this.uuid();
    this.swaps.set(tx, { before: this.work, after });
    this.startStep = tx;
    this.keepWork(after);
  }
  /** How the open work was started is recorded: an undo of its start names that record. */
  workStarted(props: Props<'work.start'>, place: Place = {}) {
    const seq = this.event('work.start', props, place);
    if (this.startStep) this.stepRecorded(this.startStep, seq);
    this.startStep = null;
    return seq;
  }
  /** Undo or redo of such a step opens the work on its other side again. Call it while the open work is still there. */
  workRestored(kind: 'undo' | 'redo', tx: string) {
    if (!this.on.value) return;
    this.flush();
    const swap = this.swaps.get(tx);
    this.startStep = null;
    this.keepWork((swap && (kind === 'undo' ? swap.before : swap.after)) ?? this.uuid());
  }

  /**
   * Called before the open work changes and before den-kit closes (`closing`): what waits to be recorded goes
   * out. What is recorded after den-kit has closed is lost, so a flusher that is told so records at once.
   */
  onFlush(flusher: (closing: boolean) => void): () => void {
    this.flushers.push(flusher);
    return () => {
      this.flushers = this.flushers.filter(each => each !== flusher);
    };
  }
  /** What waits to be recorded about the open work goes out now. */
  flush(closing = false) {
    for (const flusher of this.flushers) {
      try {
        flusher(closing);
      } catch {
        /* what it held is not recorded */
      }
    }
  }

  /** den-kit closes: the last records are made. */
  stop() {
    if (this.stopped) return;
    if (this.on.value) {
      this.flush(true);
      for (const close of this.open) close();
      this.event('app.stop', { open_ms: this.openMs() });
    }
    this.stopped = true;
    this.on.value = false;
    this.run = null;
  }

  private read(key: string): string | null {
    try {
      return this.records?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  private forgetWork() {
    try {
      this.records?.removeItem(USAGE_WORK_KEY);
    } catch {
      /* it is not used again: the next run is of another install */
    }
  }

  private keepWork(id: string) {
    this.work = id;
    const kept = `${this.run?.install} ${id}`;
    try {
      if (this.read(USAGE_WORK_KEY) !== kept) this.records?.setItem(USAGE_WORK_KEY, kept);
    } catch {
      /* this run still has it */
    }
  }
}

/**
 * Makes records while the host's answer says usage data is on: a run for each install ID it gives. Returns a
 * function that stops following.
 */
export function followConsent(
  usage: Usage,
  consent: Pick<Consent, 'state' | 'run' | 'onChange'>,
): () => void {
  /** The install records are made for; null while none are made. */
  let install: string | null = null;
  let following = true;
  const look = async () => {
    const state = await consent.state();
    const now = state.is === 'answered' ? (state.usage?.install ?? null) : null;
    if (!following || (now && now === install)) return;
    install = null;
    if (!now) {
      usage.forget();
      return;
    }
    usage.end();
    const run = await consent.run();
    // A run of another install: the state has changed again, and the next look follows it.
    if (!following || run?.install !== now) return;
    install = now;
    usage.begin(run);
  };
  // One look at a time: each starts from what the one before it left.
  let looking: Promise<void> = Promise.resolve();
  const next = () => {
    // Nothing is recorded until the answer can be read.
    looking = looking.then(look).catch(() => undefined);
  };
  const stop = consent.onChange(next);
  next();
  return () => {
    following = false;
    stop();
  };
}
