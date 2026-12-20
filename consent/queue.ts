// The usage records that wait on a device to be sent (sender.ts sends them), kept in the
// host's storage so that closing den-kit loses none. They wait in chunks: the records of one
// run that are sent together, with what the run says about the app and the device. Each chunk
// is a record of the host's storage, written a moment after it changes and removed once it is
// sent. When too many records wait, or one waits too long, the oldest chunks are let go.
import type { Storage } from '../src/host/index.ts';
import {
  USAGE_FORMAT,
  UUID,
  areUsageValues,
  isUsageRecord,
  type UsageRecord,
  type UsageValue,
} from '../src/host/usage.ts';

/** The records of the host's storage that hold a chunk each: this, when the chunk was begun, and a random ID. */
export const QUEUE_PREFIX = 'den-kit:usage:';

/** A run of an install, and what it says about the app and the device. */
export interface RunHeader {
  install: string;
  run: string;
  app: Record<string, UsageValue>;
}
/** What is sent together. */
export interface Chunk extends RunHeader {
  records: UsageRecord[];
}
/** A chunk that waits, by the key it is kept under. */
export interface Waiting {
  key: string;
  chunk: Chunk;
}

export const QUEUE_LIMITS = {
  /**
   * The records of a chunk, and the characters they take as JSON: a chunk is one request, and a browser sends
   * at most 64 KiB in the requests it finishes for a page that is gone.
   */
  chunkRecords: USAGE_FORMAT.batch,
  chunkChars: 60_000,
  /** The records that wait, and how long one waits. */
  records: 20_000,
  ageMs: 30 * 24 * 60 * 60 * 1000,
  /** A chunk is written this long after its first change that is not kept. */
  keepAfterMs: 2000,
} as const;

export interface QueueParts {
  storage: Pick<Storage, 'read' | 'write' | 'remove' | 'keys'>;
  now(): number;
  uuid(): string;
  /** Runs `run` after `ms`; the result cancels it. */
  later(run: () => void, ms: number): () => void;
  /** Records were let go: too many or too old ones waited. */
  dropped(count: number): void;
}

/**
 * Writes to the host's storage in turn, the newest value of each key (null removes it), so that a write asked
 * for before a removal never comes after it. A write the host refuses is not tried again: its chunk waits in
 * memory, and is sent while den-kit stays open.
 */
function inTurn(storage: Pick<Storage, 'write' | 'remove'>) {
  const pending = new Map<string, string | null>();
  let writing: Promise<void> = Promise.resolve();
  const drain = () => {
    writing = writing.then(async () => {
      for (const [key, value] of pending) {
        pending.delete(key);
        try {
          if (value === null) await storage.remove(key);
          else await storage.write(key, value);
        } catch {
          /* see above */
        }
      }
    });
    return writing;
  };
  return {
    set(key: string, value: string | null) {
      pending.set(key, value);
      void drain();
    },
    async settled() {
      while (pending.size) await drain();
      await writing;
    },
  };
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** A chunk as it was written, without what is not a record; null when it is not one. */
function readChunk(text: string | null): Chunk | null {
  let data: unknown;
  try {
    data = text === null ? null : JSON.parse(text);
  } catch {
    return null;
  }
  if (
    !isObject(data) ||
    typeof data.install !== 'string' ||
    !UUID.test(data.install) ||
    typeof data.run !== 'string' ||
    !UUID.test(data.run) ||
    !areUsageValues(data.app) ||
    !Array.isArray(data.records)
  )
    return null;
  return {
    install: data.install,
    run: data.run,
    app: data.app,
    records: data.records.filter(isUsageRecord).slice(0, QUEUE_LIMITS.chunkRecords),
  };
}

interface Entry {
  chunk: Chunk;
  /** The characters its records take as JSON. */
  chars: number;
  /** No record joins it: it was left by an earlier run, or it is being sent. */
  closed: boolean;
  /** It differs from what the host's storage has, and whether the storage has it at all. */
  changed: boolean;
  stored: boolean;
}

export class Queue {
  private readonly parts: QueueParts;
  private readonly writes: ReturnType<typeof inTurn>;
  /** By key, oldest first. */
  private entries = new Map<string, Entry>();
  private run: RunHeader | null = null;
  /** The chunk the run's records join. */
  private open: string | null = null;
  private count = 0;
  private stamped = 0;
  private keeping: (() => void) | null = null;

  constructor(parts: QueueParts) {
    this.parts = parts;
    this.writes = inTurn(parts.storage);
  }

  /** How many records wait. */
  get waiting(): number {
    return this.count;
  }

  /**
   * Reads what earlier runs left. A chunk `ours` does not know the install of is let go, as are those that
   * cannot be read, and the oldest when too many records wait or one has waited too long.
   */
  async read(ours: (install: string) => boolean): Promise<void> {
    const { storage } = this.parts;
    const keys = (await storage.keys(QUEUE_PREFIX)).sort();
    const left = new Map<string, Entry>();
    let old = 0;
    for (const key of keys) {
      if (this.entries.has(key)) continue;
      let text: string | null;
      try {
        text = await storage.read(key);
      } catch {
        continue; // it stays for the next time den-kit opens
      }
      const chunk = readChunk(text);
      if (!chunk || !chunk.records.length || !ours(chunk.install)) {
        this.writes.set(key, null);
        continue;
      }
      if (this.tooOld(key)) {
        old += chunk.records.length;
        this.writes.set(key, null);
        continue;
      }
      left.set(key, { chunk, chars: 0, closed: true, changed: false, stored: true });
      this.count += chunk.records.length;
    }
    // What this run added since it began is newer than all of it.
    this.entries = new Map([...left, ...this.entries]);
    if (old) this.parts.dropped(old);
    this.trim();
  }

  /** The records taken from now on are of this run. */
  begin(run: RunHeader) {
    this.run = run;
    this.open = null;
  }

  /** No run: no record is taken. */
  end() {
    this.run = null;
    this.open = null;
  }

  /** Takes a record of the run. True when its chunk is full, and is to be sent. */
  add(record: UsageRecord): boolean {
    if (!this.run) return false;
    let entry = this.open === null ? undefined : this.entries.get(this.open);
    const chars = JSON.stringify(record).length + 1;
    if (
      !entry ||
      entry.closed ||
      entry.chunk.records.length >= QUEUE_LIMITS.chunkRecords ||
      entry.chars + chars > QUEUE_LIMITS.chunkChars
    ) {
      // Keys sort by when their chunk was begun, also for two begun in the same millisecond.
      this.stamped = Math.max(Math.round(this.parts.now()), this.stamped + 1);
      this.open = `${QUEUE_PREFIX}${String(this.stamped).padStart(13, '0')}-${this.parts.uuid()}`;
      entry = {
        chunk: { ...this.run, records: [] },
        chars: 0,
        closed: false,
        changed: true,
        stored: false,
      };
      this.entries.set(this.open, entry);
    }
    entry.chunk.records.push(record);
    entry.chars += chars;
    entry.changed = true;
    this.count++;
    this.trim();
    this.keeping ??= this.parts.later(() => {
      this.keeping = null;
      this.keep();
    }, QUEUE_LIMITS.keepAfterMs);
    return (
      entry.chunk.records.length >= QUEUE_LIMITS.chunkRecords ||
      entry.chars >= QUEUE_LIMITS.chunkChars
    );
  }

  /** The chunks that wait, oldest first. None of them takes another record. */
  all(): Waiting[] {
    this.expire();
    this.open = null;
    return [...this.entries].map(([key, entry]) => {
      entry.closed = true;
      return { key, chunk: entry.chunk };
    });
  }

  /** The oldest chunk that waits, which takes no other record from now on; null when none waits. */
  oldest(): Waiting | null {
    this.expire();
    const first = this.entries.entries().next().value;
    if (!first) return null;
    const [key, entry] = first;
    entry.closed = true;
    if (this.open === key) this.open = null;
    return { key, chunk: entry.chunk };
  }

  /** Whether a chunk still waits. */
  has(key: string): boolean {
    return this.entries.has(key);
  }

  /** A chunk was sent, or is let go. */
  remove(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    this.count -= entry.chunk.records.length;
    if (this.open === key) this.open = null;
    if (entry.stored) this.writes.set(key, null);
  }

  /** Lets go of every chunk, or of those of one install. */
  clear(install?: string) {
    for (const [key, entry] of this.entries)
      if (install === undefined || entry.chunk.install === install) this.remove(key);
  }

  /** Lets go of the records with these names, in every chunk. Returns how many there were. */
  strip(names: readonly string[]): number {
    if (!names.length) return 0;
    let gone = 0;
    for (const [key, entry] of this.entries) {
      const records = entry.chunk.records.filter(record => !names.includes(record.name));
      const fewer = entry.chunk.records.length - records.length;
      if (!fewer) continue;
      gone += fewer;
      this.count -= fewer;
      if (!records.length) {
        this.entries.delete(key);
        if (this.open === key) this.open = null;
        if (entry.stored) this.writes.set(key, null);
        continue;
      }
      entry.chunk = { ...entry.chunk, records };
      entry.chars = records.reduce((sum, record) => sum + JSON.stringify(record).length + 1, 0);
      entry.changed = true;
    }
    if (gone) this.keep();
    return gone;
  }

  /** Writes what changed to the host's storage now. The promise settles when it is there. */
  keep(): Promise<void> {
    this.keeping?.();
    this.keeping = null;
    for (const [key, entry] of this.entries) {
      if (!entry.changed) continue;
      entry.changed = false;
      entry.stored = true;
      this.writes.set(key, JSON.stringify(entry.chunk));
    }
    return this.writes.settled();
  }

  /** Whether a chunk has waited too long, by when its key says it was begun. */
  private tooOld(key: string): boolean {
    const begun = Number(key.slice(QUEUE_PREFIX.length).split('-')[0]);
    return !(begun > this.parts.now() - QUEUE_LIMITS.ageMs);
  }

  /**
   * Lets go of the chunks that have waited too long. It is done each time chunks are taken to be sent: den-kit
   * may have stayed open, or its device asleep, since they were read.
   */
  private expire() {
    let old = 0;
    for (const [key, entry] of this.entries) {
      if (!this.tooOld(key)) continue;
      old += entry.chunk.records.length;
      this.remove(key);
    }
    if (old) this.parts.dropped(old);
  }

  /** Lets go of the oldest chunks while too many records wait. */
  private trim() {
    let dropped = 0;
    while (this.count > QUEUE_LIMITS.records && this.entries.size > 1) {
      const [key, entry] = this.entries.entries().next().value!;
      dropped += entry.chunk.records.length;
      this.remove(key);
    }
    if (dropped) this.parts.dropped(dropped);
  }
}
