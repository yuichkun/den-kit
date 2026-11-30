// Sends the usage records that wait (desktop/usage/store.ts) to the receiver, and asks the
// receiver to forget an install whose person turned usage data off.
//
// A batch is the records of one launch (src/host/usage-batch.ts is its format): one JSON POST
// to <address>/batch, with no cookies and no redirects followed. Records go a minute after
// the first of them came, at once when they fill a batch, shortly after den-kit starts (what
// waited since the last time) and when it closes. The receiver takes a batch with 2xx, and
// says with 400 or 413 that it is not a batch or too large: such a batch is let go of, since
// it never becomes valid. After any other answer, or none, the batch waits and is tried again
// after 1, 5 and 30 minutes and then every hour, or later when the receiver says so
// (Retry-After). The receiver may get a batch twice (its answer was lost): the launch's ID
// and the records' numbers tell it.
//
// A request to forget is {"v":1,"install":…} to <address>/forget, tried again the same way
// until the receiver takes it.
import {
  MAX_BATCH_BYTES,
  MAX_BATCH_RECORDS,
  USAGE_BATCH_VERSION,
  batchProblem,
  type UsageBatch,
  type UsageRecord,
} from '../../src/host/usage-batch.ts';
import type { StoredBatch, UsageStore } from './store.ts';

/** How long a record waits for others to go with it. */
export const SEND_AFTER_MS = 60_000;
/** How soon after den-kit starts what waited since the last time goes out. */
export const START_AFTER_MS = 5_000;
/** The waits before each try again after a failure; the last repeats. */
export const RETRY_MS = [60_000, 5 * 60_000, 30 * 60_000, 60 * 60_000];
/** The longest wait the receiver may ask for. */
const MAX_WAIT_MS = 24 * 60 * 60_000;
const SEND_TIMEOUT_MS = 30_000;

export type Timer = ReturnType<typeof setTimeout>;
export interface Timers {
  after(ms: number, run: () => void): Timer;
  clear(timer: Timer): void;
}
const SYSTEM_TIMERS: Timers = {
  after: (ms, run) => setTimeout(run, ms),
  clear: timer => clearTimeout(timer),
};

/** The receiver's answer: its status, and how long it asks to wait before the next try, when it says. */
export interface Answer {
  status: number;
  retryAfterMs?: number;
}
/** Sends one request and resolves with the answer; rejects when none came. */
export type Post = (url: string, body: string, signal: AbortSignal) => Promise<Answer>;
const taken = (answer: Answer | null) => !!answer && answer.status >= 200 && answer.status < 300;
/** The receiver says that what it got is not a batch, or too large. */
const refused = (answer: Answer | null) => answer?.status === 400 || answer?.status === 413;

/** A Retry-After header, seconds or a date, as milliseconds from `now`. */
export function retryAfterMs(header: string | null, now: number): number | undefined {
  const value = header?.trim();
  if (!value) return undefined;
  const ms = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms > 0 ? ms : undefined;
}

/** POST with Node's fetch: no cookies, no redirects followed, and only these headers of den-kit's. */
export async function postJson(url: string, body: string, signal: AbortSignal): Promise<Answer> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'user-agent': 'den-kit' },
    body,
    redirect: 'error',
    signal,
  });
  await response.body?.cancel();
  return {
    status: response.status,
    retryAfterMs: retryAfterMs(response.headers.get('retry-after'), Date.now()),
  };
}

/** What the sender reads and changes of what den-kit keeps about the person's choice (desktop/analytics.ts). */
export interface SenderState {
  /** The install's ID while usage data may be sent; null otherwise. */
  install(): string | null;
  /** A batch is about to go out with the install's ID. */
  sending(): void;
  /** The IDs the receiver is still to be asked to forget. */
  forgetting(): readonly string[];
  /** The receiver took the request to forget this ID. */
  forgotten(install: string): void;
}

export interface UsageSenderOptions {
  /** The receiver's address, such as https://example.com/v1: batches go to <url>/batch and requests to forget to <url>/forget. */
  url: string;
  store: UsageStore;
  state: SenderState;
  post?: Post;
  now?: () => Date;
  timers?: Timers;
}

/**
 * The batch as it is sent, with the records it holds: as many as fit in MAX_BATCH_BYTES. Its
 * `json` is null when these records make no batch a receiver takes.
 */
export function batchBody(
  install: string,
  stored: StoredBatch,
  sentAt: Date,
): { json: string | null; records: UsageRecord[] } {
  let records = stored.records;
  for (;;) {
    const batch: UsageBatch = {
      v: USAGE_BATCH_VERSION,
      install,
      run: stored.run,
      sent_at: sentAt.toISOString(),
      app: stored.app,
      records,
    };
    if (batchProblem(batch) !== null) return { json: null, records };
    const json = JSON.stringify(batch);
    if (Buffer.byteLength(json) <= MAX_BATCH_BYTES) return { json, records };
    if (records.length === 1) return { json: null, records };
    records = records.slice(0, Math.ceil(records.length / 2));
  }
}

export class UsageSender {
  private readonly url: string;
  private readonly store: UsageStore;
  private readonly state: SenderState;
  private readonly post: Post;
  private readonly now: () => Date;
  private readonly timers: Timers;
  private timer: Timer | null = null;
  /** The sending on its way; the next one starts when it is done. */
  private turn: Promise<void> | null = null;
  /** Failed tries in a row. */
  private failures = 0;
  /** Gives up what is on its way. */
  private abort = new AbortController();
  private disposed = false;

  constructor(options: UsageSenderOptions) {
    this.url = options.url;
    this.store = options.store;
    this.state = options.state;
    this.post = options.post ?? postJson;
    this.now = options.now ?? (() => new Date());
    this.timers = options.timers ?? SYSTEM_TIMERS;
  }

  /** At launch: what a launch before left, and what the receiver is still to forget, goes out shortly. */
  start() {
    const left = this.state.install() ? this.store.next(1)?.over : false;
    if (left || this.state.forgetting().length) this.schedule(START_AFTER_MS, true);
  }

  /** A record came. */
  wake() {
    // The sending on its way looks again when it is done, and the wait after a failure stands.
    if (this.turn || this.failures) return;
    this.plan();
  }

  /** The person turned usage data off: what was on its way is given up, and the receiver is asked to forget. */
  reset() {
    this.abort.abort();
    this.abort = new AbortController();
    this.cancel();
    this.failures = 0;
    if (this.state.forgetting().length) this.schedule(0);
  }

  /**
   * Before quitting: nothing more comes, so what began and did not end goes as it is. One try
   * to send everything, given up after `timeoutMs` (what is left waits for the next launch).
   */
  async flush(timeoutMs: number) {
    this.cancel();
    this.store.close();
    const limit = AbortSignal.timeout(timeoutMs);
    await Promise.race([
      this.send(limit, true),
      new Promise(given => limit.addEventListener('abort', given, { once: true })),
    ]);
  }

  dispose() {
    this.disposed = true;
    this.abort.abort();
    this.cancel();
  }

  private schedule(ms: number, replace = false) {
    if (this.disposed) return;
    if (this.timer) {
      if (!replace) return;
      this.timers.clear(this.timer);
    }
    this.timer = this.timers.after(ms, () => {
      this.timer = null;
      void this.send(null, false);
    });
  }

  private cancel() {
    if (this.timer) this.timers.clear(this.timer);
    this.timer = null;
  }

  /** Set the wait for the records that may go: none when they fill a batch, a minute otherwise. */
  private plan() {
    const sendable = this.state.install() ? this.store.sendable : 0;
    if (sendable >= MAX_BATCH_RECORDS) this.schedule(0, true);
    else if (sendable) this.schedule(SEND_AFTER_MS);
  }

  /** One sending after the other. */
  private send(limit: AbortSignal | null, all: boolean): Promise<void> {
    const before = this.turn;
    const turn: Promise<void> = (async () => {
      await before;
      await this.work(limit, all).catch(() => undefined);
    })().finally(() => {
      if (this.turn === turn) this.turn = null;
    });
    this.turn = turn;
    return turn;
  }

  /**
   * Ask the receiver to forget what it is still to forget, and send the records that may go:
   * every launch that is over, and of the one that runs what waits (`all`: also what comes
   * while this goes on).
   */
  private async work(limit: AbortSignal | null, all: boolean) {
    if (this.disposed) return;
    const abort = this.abort;
    const signals = limit ? [abort.signal, limit] : [abort.signal];
    // Set when something is to be tried again: how long the receiver asked to wait, or 0.
    let wait: number | null = null;
    // The list changes as the receiver takes the requests.
    const installs = [...this.state.forgetting()];
    for (const install of installs) {
      const answer = await this.ask(
        '/forget',
        JSON.stringify({ v: USAGE_BATCH_VERSION, install }),
        signals,
      );
      if (abort.signal.aborted) return;
      if (taken(answer)) this.state.forgotten(install);
      else wait = Math.max(wait ?? 0, answer?.retryAfterMs ?? 0);
    }
    // A batch of the launch that runs went in this turn.
    let ran = false;
    for (;;) {
      const install = this.state.install();
      const stored = install ? this.store.next(MAX_BATCH_RECORDS) : null;
      if (!install || !stored) break;
      if (!stored.over && !all) {
        // What came while a batch was on its way waits its minute, unless it fills a batch.
        if (ran && stored.records.length < MAX_BATCH_RECORDS) break;
        ran = true;
      }
      const body = batchBody(install, stored, this.now());
      if (body.json === null) {
        this.store.gone(stored.run, body.records);
        continue;
      }
      this.state.sending();
      const answer = await this.ask('/batch', body.json, signals);
      if (abort.signal.aborted) return;
      if (!taken(answer) && !refused(answer)) {
        wait = Math.max(wait ?? 0, answer?.retryAfterMs ?? 0);
        break;
      }
      this.store.gone(stored.run, body.records);
    }
    if (wait === null) {
      this.failures = 0;
      this.plan();
      return;
    }
    this.failures++;
    const retry = RETRY_MS[Math.min(this.failures, RETRY_MS.length) - 1]!;
    this.schedule(Math.min(Math.max(retry, wait), MAX_WAIT_MS), true);
  }

  /** One request: the receiver's answer, or null when none came. */
  private async ask(path: string, body: string, signals: AbortSignal[]): Promise<Answer | null> {
    try {
      return await this.post(
        `${this.url}${path}`,
        body,
        AbortSignal.any([...signals, AbortSignal.timeout(SEND_TIMEOUT_MS)]),
      );
    } catch {
      return null;
    }
  }
}
