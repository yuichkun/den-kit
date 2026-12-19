// Sends the usage records that wait (queue.ts) to the receiver, as requests to the host's
// account service: a minute after the first record that waits, at once when a chunk is full,
// when the host asks (before it quits), and as the page goes away. A chunk leaves the queue
// only when the receiver has answered for it, so a request that fails loses nothing: it is
// made again later, after a wait that grows with each failure, or the next time den-kit
// opens. The receiver takes a record it already has only once.
import type { AccountSession } from '../src/host/index.ts';
import type { UsageRecord } from '../src/host/usage.ts';
import { Queue, type QueueParts, type RunHeader, type Waiting } from './queue.ts';

/** The form of what is sent. The receiver reads every version den-kit has sent. */
const BATCH_VERSION = 1;
const PATH = '/v1/usage/batch';

export const SEND = {
  /** What waits is sent this long after the first record that waits. */
  afterMs: 60_000,
  /** A request is given up when it has had no answer for this long. */
  timeoutMs: 30_000,
  /** After a request that failed, the next is made this much later: twice as long after each failure, up to the longest. */
  retryMs: 60_000,
  longestRetryMs: 30 * 60_000,
  /** The longest that the wait the receiver asks for is followed. */
  longestWaitMs: 24 * 60 * 60_000,
} as const;

export interface SenderParts extends QueueParts {
  /** A request to the receiver; it carries the person's session while they are signed in. */
  fetch: AccountSession['fetch'];
  /** Whether the records of this install may be sent: it is one of this device's, and was not asked to be deleted. */
  ours(install: string): boolean;
  /** The record names the receiver has stopped (`*`: all), as it said in its last answer. */
  stopped(off: readonly string[] | '*'): void;
  /** Records were let go because the receiver refused them. */
  refused(count: number): void;
  /** The receiver takes no records while this account is signed in: the account's answer is no. */
  accountOff(): void;
}

interface Answered {
  status: number;
  /** The seconds to wait that the receiver gave, or NaN. */
  retryAfter: number;
  body: Record<string, unknown>;
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
const offOf = (body: Record<string, unknown>): string[] | '*' =>
  body.off === '*'
    ? '*'
    : Array.isArray(body.off)
      ? body.off.filter((name): name is string => typeof name === 'string')
      : [];

export class Sender {
  /**
   * Installs a request of whose records got no answer since den-kit opened: the receiver may have taken them,
   * or may take them yet.
   */
  readonly unsure = new Set<string>();
  private readonly parts: SenderParts;
  private readonly queue: Queue;
  private reading: Promise<void> | null = null;
  private opened: Promise<void> | null = null;
  private timer: (() => void) | null = null;
  private pumping: Promise<void> | null = null;
  /** The chunks a request is on its way for, and those requests. */
  private flying = new Set<string>();
  private requests = new Set<Promise<unknown>>();
  private failures = 0;
  /** No request is made before this time. */
  private holdUntil = 0;
  private leaving = false;
  private soon = false;

  constructor(parts: SenderParts) {
    this.parts = parts;
    this.queue = new Queue(parts);
  }

  /** Reads what earlier runs left. It is read once. */
  private read(): Promise<void> {
    this.reading ??= this.queue.read(this.parts.ours).catch(() => undefined);
    return this.reading;
  }

  /** Reads what earlier runs left, and starts to send it. */
  open(): Promise<void> {
    this.opened ??= this.read().then(() => {
      if (this.queue.waiting) void this.pump();
    });
    return this.opened;
  }

  /** The records taken from now on are of this run. */
  begin(run: RunHeader) {
    this.queue.begin(run);
  }

  /** No run: no record is taken. */
  end() {
    this.queue.end();
  }

  take(record: UsageRecord) {
    const full = this.queue.add(record);
    if (this.leaving) this.sendSoon();
    else if (full) void this.pump();
    else this.wake(SEND.afterMs);
  }

  /** Lets go of the records with these names that wait. Returns how many there were. */
  strip(names: readonly string[]): number {
    return this.queue.strip(names);
  }

  /**
   * Lets go of everything that waits, or of what waits of one install: what earlier runs left as well, also
   * when it was not read yet. Settles when it is gone from the host's storage and no request is on its way.
   */
  async clear(install?: string): Promise<void> {
    this.queue.clear(install);
    // What earlier runs left is in the queue only once it is read.
    await this.read();
    this.queue.clear(install);
    await this.queue.keep();
    while (this.requests.size) await Promise.allSettled(this.requests);
  }

  /**
   * Asks the receiver which record names it has stopped, with a batch of no records. Null when it gave no
   * answer.
   */
  async ask(run: RunHeader): Promise<readonly string[] | '*' | null> {
    const answer = await this.post(run, [], false);
    if (answer?.status === 200 && isCount(answer.body.accepted)) {
      const off = offOf(answer.body);
      this.parts.stopped(off);
      return off;
    }
    if (answer?.status === 403 && answer.body.error === 'usage_off') this.parts.accountOff();
    return null;
  }

  /** Writes what waits to the host's storage now. */
  keep(): Promise<void> {
    return this.queue.keep();
  }

  /** Tries now to send everything that waits; what is not sent is in the host's storage when this settles. */
  async flush(): Promise<void> {
    const kept = this.queue.keep();
    this.holdUntil = 0;
    await Promise.all([kept, this.pump()]);
    await this.queue.keep();
  }

  /**
   * The page goes away (true), or is shown again after the browser kept it (false). As it goes, everything
   * that waits is sent in requests that the browser finishes without the page, and so is each record taken
   * after that.
   */
  leave(leaving: boolean) {
    this.leaving = leaving;
    if (leaving) this.sendLeaving();
  }

  private sendLeaving() {
    const all = this.queue.all();
    void this.queue.keep();
    for (const waiting of all) if (!this.flying.has(waiting.key)) void this.send(waiting, true);
  }

  /** The records taken in one turn go in one request. */
  private sendSoon() {
    if (this.soon) return;
    this.soon = true;
    queueMicrotask(() => {
      this.soon = false;
      if (this.leaving) this.sendLeaving();
    });
  }

  private wake(ms: number) {
    this.timer ??= this.parts.later(() => {
      this.timer = null;
      void this.pump();
    }, ms);
  }

  /** Sends what waits, oldest first, until nothing waits or a request fails. */
  private pump(): Promise<void> {
    // The loop starts in a later turn, when `pumping` is set: with nothing to send it ends at once, and clears it.
    this.pumping ??= Promise.resolve().then(async () => {
      try {
        for (;;) {
          if (this.parts.now() < this.holdUntil) break;
          const next = this.queue.oldest();
          if (!next || this.flying.has(next.key)) break;
          if ((await this.send(next, false)) === 'kept') break;
        }
      } finally {
        this.pumping = null;
        this.timer?.();
        this.timer = null;
        if (this.queue.waiting)
          this.wake(Math.max(this.holdUntil - this.parts.now(), SEND.afterMs));
      }
    });
    return this.pumping;
  }

  private async post(
    run: RunHeader,
    records: readonly UsageRecord[],
    leaving: boolean,
  ): Promise<Answered | null> {
    const request = (async (): Promise<Answered | null> => {
      try {
        const response = await this.parts.fetch(PATH, {
          method: 'POST',
          // Text without a content type of its own: a browser sends it to another origin without asking first.
          body: JSON.stringify({
            v: BATCH_VERSION,
            install: run.install,
            run: run.run,
            sent_at: Math.round(this.parts.now()),
            app: run.app,
            records,
          }),
          ...(leaving ? { keepalive: true } : { signal: AbortSignal.timeout(SEND.timeoutMs) }),
        });
        const body: unknown = await response.json().catch(() => null);
        return {
          status: response.status,
          retryAfter: Number(response.headers.get('retry-after') ?? NaN),
          body: isObject(body) ? body : {},
        };
      } catch {
        return null;
      }
    })();
    this.requests.add(request);
    try {
      return await request;
    } finally {
      this.requests.delete(request);
    }
  }

  /** Sends a chunk. `done`: it left the queue; `kept`: it waits, and no request is made for a while. */
  private async send({ key, chunk }: Waiting, leaving: boolean): Promise<'done' | 'kept'> {
    if (!this.parts.ours(chunk.install)) {
      this.queue.remove(key);
      return 'done';
    }
    this.flying.add(key);
    const answer = await this.post(chunk, chunk.records, leaving).finally(() =>
      this.flying.delete(key),
    );
    if (!answer) {
      this.unsure.add(chunk.install);
      return this.failed();
    }
    const { status, body } = answer;
    if (status === 200 && isCount(body.accepted)) {
      this.queue.remove(key);
      this.failures = 0;
      this.holdUntil = 0;
      this.parts.stopped(offOf(body));
      return 'done';
    }
    if (
      (status === 400 && body.error === 'invalid_request') ||
      (status === 413 && body.error === 'too_large')
    ) {
      // Sending it again would be refused again.
      if (this.queue.has(key)) this.parts.refused(chunk.records.length);
      this.queue.remove(key);
      return 'done';
    }
    if (status === 403 && body.error === 'usage_off') {
      this.queue.clear(chunk.install);
      this.parts.accountOff();
      return 'done';
    }
    if (status === 429 && body.error === 'limit_reached' && answer.retryAfter > 0) {
      this.holdUntil = this.parts.now() + Math.min(answer.retryAfter * 1000, SEND.longestWaitMs);
      return 'kept';
    }
    // Anything else is not the receiver's answer to these records: it has none of them yet, or does not read them yet.
    return this.failed();
  }

  private failed(): 'kept' {
    this.failures++;
    this.holdUntil =
      this.parts.now() + Math.min(SEND.longestRetryMs, SEND.retryMs * 2 ** (this.failures - 1));
    return 'kept';
  }
}
