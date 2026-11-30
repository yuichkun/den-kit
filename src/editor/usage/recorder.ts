// Usage makes den-kit's usage records (events.ts lists them) and hands each to the host's
// Analytics, only while the person allows usage data: what happened before that is never
// recorded. A record is a moment (event) or something that takes time (start, then end). Each
// has its number within the launch and the random ID of the work it happened in. That ID is
// made here for each work the person starts and kept beside the editor's records; it is not in
// the work or its file, so it tells nothing about a work that is shared. Turning usage data
// off lets go of it, and turning it on again starts a launch of its own with new IDs. Whatever
// goes wrong here loses only the record: den-kit goes on.
import { ref } from 'vue';
import type { Analytics } from '../../host/analytics.ts';
import { UUID, type UsageRecord } from '../../host/usage-batch.ts';
import { RECORD_PREFIX, type StorageLike } from '../session.ts';
import { fitProps, type EventName, type Props } from './events.ts';

/** The random ID of the open work, as usage records name it. */
export const USAGE_WORK_KEY = `${RECORD_PREFIX}usage-work`;
/** How long stop() waits for the host to take the last records. */
const STOP_WAIT_MS = 1000;

/** What `app.active` adds up over a minute. */
const TALLIES = ['front_ms', 'inputs', 'notes', 'sound_ms', 'part_moves'] as const;
export type Tally = (typeof TALLIES)[number];
const noTallies = () => Object.fromEntries(TALLIES.map(key => [key, 0])) as Record<Tally, number>;

/** Where a record belongs, when that is not "now, by itself". */
export interface Place {
  /** The number of the record it is part of. */
  parent?: number | null;
  /** When it happened, and how long it took. */
  at?: Date;
  ms?: number;
  /** A number taken earlier with reserve(). */
  seq?: number;
}

/** Something that takes time: a record goes out when it ends. */
export interface Span<N extends EventName = EventName> {
  /** Its number, for the records that are part of it; null when nothing is recorded. */
  readonly seq: number | null;
  end(props?: Props<N>): void;
}
const NO_SPAN: Span<never> = { seq: null, end: () => undefined };

export interface UsageOptions {
  now?: () => Date;
  /** Milliseconds that only go forward, for how long things take. */
  clock?: () => number;
  uuid?: () => string;
}

export class Usage {
  /** The person allows usage data: records are made. */
  readonly on = ref(false);
  /** Records that were not made because a value did not fit what the record may hold. */
  refused = 0;
  readonly now: () => Date;
  readonly clock: () => number;
  private readonly analytics: Pick<Analytics, 'record' | 'dropped'>;
  private readonly records: StorageLike | null;
  private readonly uuid: () => string;
  private readonly opened: number;
  /** The random ID of this launch, and the number of its next record. */
  private run: string;
  private next = 0;
  /** Counted up each time recording begins: what began before is not ended into it. */
  private period = 0;
  private work: string | null = null;
  /** The work before and after each start of another work, by the step of the history that made it. */
  private swaps = new Map<string, { before: string | null; after: string }>();
  private tallies = noTallies();
  private flushers: Array<(why: 'work' | 'stop') => void> = [];
  private handing = new Set<Promise<void>>();
  private stopped = false;

  constructor(
    analytics: Pick<Analytics, 'record' | 'dropped'>,
    records: StorageLike | null,
    options: UsageOptions = {},
  ) {
    this.analytics = analytics;
    this.records = records;
    this.now = options.now ?? (() => new Date());
    this.clock = options.clock ?? (() => performance.now());
    this.uuid = options.uuid ?? (() => crypto.randomUUID());
    this.opened = this.clock();
    this.run = this.uuid();
  }

  /** The person's answer about usage data: recording begins, or ends and forgets its IDs. */
  allow(on: boolean) {
    if (this.stopped) return;
    if (!on) {
      this.on.value = false;
      this.work = null;
      this.swaps.clear();
      // Also an ID kept by a launch before this one.
      try {
        if (this.read(USAGE_WORK_KEY) !== null) this.records?.removeItem(USAGE_WORK_KEY);
      } catch {
        /* it is made anew the next time anyway */
      }
      return;
    }
    if (this.on.value) return;
    if (this.period++) {
      this.run = this.uuid();
      this.next = 0;
    }
    const kept = this.read(USAGE_WORK_KEY);
    this.keepWork(kept && UUID.test(kept) ? kept : this.uuid());
    this.tallies = noTallies();
    this.on.value = true;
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
    return this.on.value && !this.stopped ? this.next++ : null;
  }

  /** Something happened. Returns the record's number, or null when none was made. */
  event<N extends EventName>(name: N, props: Props<N> = {}, place: Place = {}): number | null {
    return this.make(name, props, place);
  }

  /** The same for a name and values put together while running (the parts of an edit). */
  make(name: string, props: Readonly<Record<string, unknown>>, place: Place = {}): number | null {
    if (!this.on.value || this.stopped) return null;
    const fitted = fitProps(name, props);
    if (!fitted) {
      this.refused++;
      return null;
    }
    const seq = place.seq ?? this.next++;
    this.hand(
      {
        seq,
        name,
        at: (place.at ?? this.now()).toISOString(),
        ...(place.ms === undefined ? {} : { ms: Math.max(0, Math.round(place.ms)) }),
        ...(this.work ? { work: this.work } : {}),
        ...(place.parent == null ? {} : { parent: place.parent }),
        props: fitted,
      },
      false,
    );
    return seq;
  }

  /**
   * Something began. The host gets its record at once, held back in case den-kit stops before
   * it ends, and again, with how long it took and what `end` adds, when it ends.
   */
  start<N extends EventName>(
    name: N,
    props: Props<N> = {},
    place: Pick<Place, 'parent'> = {},
  ): Span<N> {
    if (!this.on.value || this.stopped) return NO_SPAN;
    const fitted = fitProps(name, props);
    if (!fitted) {
      this.refused++;
      return NO_SPAN;
    }
    const began = this.clock();
    const period = this.period;
    const record: UsageRecord = {
      seq: this.next++,
      name,
      at: this.now().toISOString(),
      ...(this.work ? { work: this.work } : {}),
      ...(place.parent == null ? {} : { parent: place.parent }),
      props: fitted,
    };
    this.hand(record, true);
    let ended = false;
    return {
      seq: record.seq,
      end: (more = {}) => {
        if (ended || !this.on.value || this.stopped || period !== this.period) return;
        ended = true;
        const rest = fitProps(name, more);
        if (!rest) this.refused++;
        this.hand(
          {
            ...record,
            ms: Math.max(0, Math.round(this.clock() - began)),
            props: { ...fitted, ...rest },
          },
          false,
        );
      },
    };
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

  /** The person started another work in place of the open one, as the step `tx` of the history. */
  workReplaced(tx: string) {
    if (!this.on.value) return;
    this.flush('work');
    const after = this.uuid();
    this.swaps.set(tx, { before: this.work, after });
    this.keepWork(after);
  }
  /** Undo or redo of such a step: the work that is open again. */
  workRestored(kind: 'undo' | 'redo', tx: string) {
    if (!this.on.value) return;
    const swap = this.swaps.get(tx);
    this.keepWork((swap && (kind === 'undo' ? swap.before : swap.after)) ?? this.uuid());
  }

  /** Records the host let go of unsent become one record of how many. */
  reportDropped() {
    const period = this.period;
    let asked: Promise<number>;
    try {
      asked = this.analytics.dropped();
    } catch {
      return;
    }
    void asked.then(
      records => {
        if (records > 0 && period === this.period) this.event('usage.dropped', { records });
      },
      () => undefined,
    );
  }

  /** Called before a work gives way to another and before den-kit stops: what waits to be recorded goes out. */
  onFlush(flusher: (why: 'work' | 'stop') => void) {
    this.flushers.push(flusher);
  }

  /** den-kit closes: the last records go out, and the host has them (or a second has passed) when this settles. */
  async stop() {
    if (this.stopped) return;
    if (this.on.value) {
      this.flush('stop');
      this.event('app.stop', { open_ms: this.openMs() });
    }
    this.stopped = true;
    await Promise.race([
      Promise.allSettled(this.handing),
      new Promise(waited => setTimeout(waited, STOP_WAIT_MS)),
    ]);
  }

  private flush(why: 'work' | 'stop') {
    for (const flusher of this.flushers) {
      try {
        flusher(why);
      } catch {
        /* what it held is not recorded */
      }
    }
  }

  private hand(record: UsageRecord, open: boolean) {
    let taken: Promise<void>;
    try {
      taken = this.analytics.record(this.run, record, open).catch(() => undefined);
    } catch {
      return;
    }
    this.handing.add(taken);
    void taken.then(() => this.handing.delete(taken));
  }

  private read(key: string): string | null {
    try {
      return this.records?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  private keepWork(id: string) {
    this.work = id;
    try {
      if (this.read(USAGE_WORK_KEY) !== id) this.records?.setItem(USAGE_WORK_KEY, id);
    } catch {
      /* this launch still has it */
    }
  }
}
