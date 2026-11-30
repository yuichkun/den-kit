// The usage records that wait to be sent (desktop/usage/sender.ts sends them), kept in the
// app's data folder so that they outlast a crash and a launch without a network: one file for
// each launch, usage/<the launch's ID>.ndjson, which only grows while den-kit runs. Its first
// line says which install the launch's records are of and which den-kit it ran in. Each line
// after it is a record (marked `open` when it is of something that has begun, until the record
// of its end takes its place) or the numbers of the records that no longer wait.
//
// A file found when den-kit starts is of a launch that is over: all it holds may go, also what
// began and never ended, and the file is removed once nothing in it waits. A launch of an
// install other than the one that sends now is removed unsent: records kept for an install ID
// the person let go of never come back. A file the data folder does not let go of is emptied
// instead. The records of the launch that runs are in memory too, so a data folder that
// refuses a write loses nothing while den-kit runs. At most MAX_STORED_RECORDS wait; past that
// the oldest are let go of and counted.
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import {
  USAGE_BATCH_VERSION,
  UUID,
  appProblem,
  recordProblem,
  type UsageApp,
  type UsageRecord,
} from '../../src/host/usage-batch.ts';

export const MAX_STORED_RECORDS = 20_000;
/** A file this long that mostly holds records that no longer wait is written again without them. */
const COMPACT_LINES = 2000;
const FILE = /^([0-9a-f-]{36})\.ndjson$/;
const OURS = /^[0-9a-f-]{36}\.ndjson(\.tmp)?$/;

interface Held {
  record: UsageRecord;
  open: boolean;
}
interface Run {
  id: string;
  /** The install the records are of: they go out only with its ID. */
  install: string;
  app: UsageApp;
  /** Nothing more comes for it. */
  over: boolean;
  /** The records that wait, by their number, in the order they first came. */
  held: Map<number, Held>;
  /** How many of them are of something that has begun and not ended. */
  opens: number;
  /** The lines of its file. */
  lines: number;
}

/** Records of one launch that may be sent now. */
export interface StoredBatch {
  run: string;
  app: UsageApp;
  /** The launch is over. */
  over: boolean;
  records: UsageRecord[];
}

export interface UsageStoreOptions {
  /** Where the files are kept. */
  directory: string;
  /** The den-kit that runs now, as its launches' records say. */
  app: UsageApp;
  /** The install's ID that records go out with now; null while none may go. */
  install: () => string | null;
  max?: number;
  /** Called with how many records were let go of unsent because too many waited. */
  dropped?: (records: number) => void;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

function parse(line: string | undefined): unknown {
  try {
    return JSON.parse(line ?? '');
  } catch {
    return null; // a line den-kit was stopped in the middle of
  }
}

/** Remove a file, or empty it when the data folder does not let go of it. */
function discard(file: string) {
  try {
    rmSync(file, { force: true });
  } catch {
    try {
      writeFileSync(file, '');
    } catch {
      /* it stays, and a launch of another install is never sent */
    }
  }
}

/** What a launch's file holds; null when it is not such a file. */
function readRun(file: string, id: string): Run | null {
  let lines: string[];
  try {
    lines = readFileSync(file, 'utf8').split('\n');
  } catch {
    return null;
  }
  const head = parse(lines[0]);
  if (
    !isObject(head) ||
    head.v !== USAGE_BATCH_VERSION ||
    head.run !== id ||
    typeof head.install !== 'string' ||
    !UUID.test(head.install) ||
    appProblem(head.app) !== null
  )
    return null;
  const run: Run = {
    id,
    install: head.install,
    app: head.app as UsageApp,
    over: true,
    held: new Map(),
    opens: 0,
    lines: 1,
  };
  for (const line of lines.slice(1)) {
    const value = parse(line);
    if (!isObject(value)) continue;
    run.lines++;
    if (Array.isArray(value.gone)) for (const seq of value.gone) run.held.delete(seq);
    else if (recordProblem(value.r) === null) {
      const record = value.r as UsageRecord;
      run.held.set(record.seq, { record, open: value.open === true });
    }
  }
  for (const held of run.held.values()) if (held.open) run.opens++;
  return run;
}

/** When the first of a launch's waiting records happened. */
const began = (run: Run) => run.held.values().next().value?.record.at ?? '';

export class UsageStore {
  private readonly directory: string;
  private readonly app: UsageApp;
  private readonly install: () => string | null;
  private readonly max: number;
  private readonly dropped: (records: number) => void;
  /** The launches with their records, the oldest first. */
  private runs = new Map<string, Run>();
  private count = 0;
  private folder = false;

  constructor(options: UsageStoreOptions) {
    this.directory = options.directory;
    this.app = options.app;
    this.install = options.install;
    this.max = options.max ?? MAX_STORED_RECORDS;
    this.dropped = options.dropped ?? (() => undefined);
    this.load();
  }

  /** How many records wait. */
  get waiting(): number {
    return this.count;
  }

  /** How many of them may go now: all but those of something that has begun in a launch that still runs. */
  get sendable(): number {
    let sendable = 0;
    for (const run of this.runs.values())
      sendable += run.over ? run.held.size : run.held.size - run.opens;
    return sendable;
  }

  /**
   * Keep a record of the launch `run`, while there is an install to send it with. One with the
   * number of a record that waits takes its place.
   */
  add(run: string, record: UsageRecord, open = false) {
    let entry = this.runs.get(run);
    if (!entry) {
      const install = this.install();
      if (!install) return;
      entry = { id: run, install, app: this.app, over: false, held: new Map(), opens: 0, lines: 0 };
      this.runs.set(run, entry);
      this.append(entry, { v: USAGE_BATCH_VERSION, run, install, app: this.app });
    }
    const before = entry.held.get(record.seq);
    if (before?.open) entry.opens--;
    if (!before) this.count++;
    entry.held.set(record.seq, { record, open });
    if (open) entry.opens++;
    this.append(entry, open ? { r: record, open: true } : { r: record });
    this.trim();
  }

  /** The records to send next: those of the oldest launch that has any that may go, in the order they began, at most `limit`. */
  next(limit: number): StoredBatch | null {
    for (const run of this.runs.values()) {
      const records: UsageRecord[] = [];
      for (const held of run.held.values()) if (run.over || !held.open) records.push(held.record);
      if (!records.length) continue;
      records.sort((a, b) => a.seq - b.seq);
      return { run: run.id, app: run.app, over: run.over, records: records.slice(0, limit) };
    }
    return null;
  }

  /** These records no longer wait: the receiver took them, or refused them for good. */
  gone(run: string, records: readonly UsageRecord[]) {
    const entry = this.runs.get(run);
    if (!entry) return;
    // A record that took a sent one's place meanwhile still waits.
    this.release(
      entry,
      records.filter(record => entry.held.get(record.seq)?.record === record).map(r => r.seq),
    );
  }

  /** Nothing more comes (den-kit closes): what began and did not end may go as it is. */
  close() {
    for (const run of this.runs.values()) run.over = true;
  }

  /** Let go of every record and remove the files. */
  clear() {
    this.runs.clear();
    this.count = 0;
    let names: string[];
    try {
      names = readdirSync(this.directory);
    } catch {
      return; // there is no folder, so there are no files
    }
    for (const name of names) if (OURS.test(name)) discard(join(this.directory, name));
  }

  private file(run: string) {
    return join(this.directory, `${run}.ndjson`);
  }

  private load() {
    let names: string[];
    try {
      names = readdirSync(this.directory);
    } catch {
      return;
    }
    const install = this.install();
    const runs: Run[] = [];
    for (const name of names) {
      if (!OURS.test(name)) continue;
      const id = FILE.exec(name)?.[1];
      const run = id && UUID.test(id) ? readRun(join(this.directory, name), id) : null;
      if (run?.held.size && run.install === install) runs.push(run);
      else discard(join(this.directory, name));
    }
    runs.sort((a, b) => (began(a) < began(b) ? -1 : began(a) > began(b) ? 1 : 0));
    for (const run of runs) {
      this.runs.set(run.id, run);
      this.count += run.held.size;
    }
    this.trim();
  }

  /** Too many wait: the oldest are let go of. */
  private trim() {
    let dropped = 0;
    for (const run of this.runs.values()) {
      if (this.count <= this.max) break;
      const seqs: number[] = [];
      for (const seq of run.held.keys()) {
        if (this.count - seqs.length <= this.max) break;
        seqs.push(seq);
      }
      dropped += seqs.length;
      this.release(run, seqs);
    }
    if (dropped) this.dropped(dropped);
  }

  private release(run: Run, seqs: readonly number[]) {
    if (!seqs.length) return;
    for (const seq of seqs) {
      if (run.held.get(seq)?.open) run.opens--;
      run.held.delete(seq);
    }
    this.count -= seqs.length;
    if (run.over && !run.held.size) {
      this.runs.delete(run.id);
      discard(this.file(run.id));
      return;
    }
    this.append(run, { gone: seqs });
    if (run.lines >= COMPACT_LINES && run.lines > 4 * (run.held.size + 1)) this.compact(run);
  }

  private append(run: Run, line: unknown) {
    try {
      if (!this.folder) mkdirSync(this.directory, { recursive: true, mode: 0o700 });
      this.folder = true;
      appendFileSync(this.file(run.id), `${JSON.stringify(line)}\n`, { mode: 0o600 });
      run.lines++;
    } catch {
      // The data folder refused the write: the record goes while den-kit runs.
      this.folder = false;
    }
  }

  /** Write a launch's file again with only what waits. */
  private compact(run: Run) {
    const lines = [
      JSON.stringify({ v: USAGE_BATCH_VERSION, run: run.id, install: run.install, app: run.app }),
    ];
    for (const held of run.held.values())
      lines.push(JSON.stringify(held.open ? { r: held.record, open: true } : { r: held.record }));
    const file = this.file(run.id);
    try {
      writeFileSync(`${file}.tmp`, `${lines.join('\n')}\n`, { mode: 0o600 });
      renameSync(`${file}.tmp`, file);
      run.lines = lines.length;
    } catch {
      /* the file stays as it is */
    }
  }
}
