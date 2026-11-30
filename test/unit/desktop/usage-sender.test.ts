// What sends the usage records that wait (desktop/usage/sender.ts): when a batch goes, what
// it holds, what happens after each answer of the receiver, the request to forget an install,
// and the last try before den-kit closes.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import {
  RETRY_MS,
  SEND_AFTER_MS,
  START_AFTER_MS,
  UsageSender,
  batchBody,
  retryAfterMs,
  type Answer,
} from '../../../desktop/usage/sender.ts';
import { UsageStore } from '../../../desktop/usage/store.ts';
import {
  MAX_BATCH_BYTES,
  MAX_BATCH_RECORDS,
  batchProblem,
  type UsageApp,
  type UsageBatch,
  type UsageRecord,
} from '../../../src/host/usage-batch.ts';

const URL = 'https://usage.example.com/v1';
const APP: UsageApp = { version: '1.0.0', os: 'macOS 26.2', arch: 'arm64', host: 'desktop' };
const INSTALL = '3f2c8f8e-6c1d-4b7a-9a52-0d2f4e6a8c10';
const install = () => INSTALL;
const RUN = '0b7d8a52-33f4-4e0b-9c44-1f1f6f0f2a10';
const BEFORE = '5c1f2b6e-8a47-4d3c-b1f0-2e9d7a6c4b38';
const START = Date.parse('2026-12-01T10:00:00.000Z');
const DAY_MS = 24 * 60 * 60_000;

const record = (seq: number, more: Partial<UsageRecord> = {}): UsageRecord => ({
  seq,
  name: 'edit',
  at: '2026-12-01T09:59:00.000Z',
  props: {},
  ...more,
});
/** A record as large as the format lets one be. */
const large = (seq: number) =>
  record(seq, {
    props: Object.fromEntries(
      Array.from({ length: 32 }, (_, i) => [`p${String(i).padStart(31, '0')}`, 'w'.repeat(48)]),
    ),
  });
const folder = () => join(mkdtempSync(join(tmpdir(), 'den-kit-usage-')), 'usage');
const settle = () => new Promise(r => setTimeout(r, 0));

/** The receiver's answer to one request: a status, an answer, no answer, or one the test gives later. */
type Reply = number | Answer | Error | 'later';

function setup(
  options: { directory?: string; install?: string | null; forgetting?: string[] } = {},
) {
  const state = {
    install: options.install === undefined ? INSTALL : options.install,
    forgetting: options.forgetting ?? [],
    sending: 0,
  };
  const store = new UsageStore({
    directory: options.directory ?? folder(),
    app: APP,
    install: () => state.install,
  });
  const scheduled: Array<{ ms: number; run: () => void; cleared: boolean }> = [];
  const posts: Array<{ url: string; body: UsageBatch; bytes: number; signal: AbortSignal }> = [];
  const replies: Reply[] = [];
  const later: Array<(answer: Answer | Error) => void> = [];
  let clock = START;
  let seq = 0;
  const sender = new UsageSender({
    url: URL,
    store,
    state: {
      install: () => state.install,
      sending: () => {
        state.sending++;
      },
      forgetting: () => state.forgetting,
      forgotten: install => {
        state.forgetting = state.forgetting.filter(id => id !== install);
      },
    },
    post: (url, body, signal) => {
      posts.push({ url, body: JSON.parse(body), bytes: Buffer.byteLength(body), signal });
      const reply = replies.shift() ?? 204;
      if (reply === 'later')
        return new Promise<Answer>((resolve, reject) =>
          later.push(answer => (answer instanceof Error ? reject(answer) : resolve(answer))),
        );
      if (reply instanceof Error) return Promise.reject(reply);
      return Promise.resolve(typeof reply === 'number' ? { status: reply } : reply);
    },
    now: () => new Date(clock),
    timers: {
      after: (ms, run) => {
        const timer = { ms, run, cleared: false };
        scheduled.push(timer);
        return timer as never;
      },
      clear: timer => {
        (timer as unknown as { cleared: boolean }).cleared = true;
      },
    },
  });
  return {
    sender,
    store,
    state,
    posts,
    replies,
    later,
    /** The waits of the timers that are set. */
    waits: () => scheduled.filter(t => !t.cleared).map(t => t.ms),
    /** Lets the wait of the timer that is set pass; its wait. */
    tick: async () => {
      const timer = scheduled.find(t => !t.cleared);
      if (!timer) return null;
      timer.cleared = true;
      clock += timer.ms;
      timer.run();
      await settle();
      return timer.ms;
    },
    /** Records of the launch that runs come, as from den-kit's page. */
    add: (count = 1, make: (seq: number) => UsageRecord = record, open = false) => {
      for (let i = 0; i < count; i++) {
        store.add(RUN, make(seq++), open);
        sender.wake();
      }
    },
    /** What each batch that went held: the numbers of its records. */
    sent: () => posts.map(p => p.body.records.map(r => r.seq)),
  };
}

describe('sending the usage records that wait', () => {
  it('sends the records of a launch together, a minute after the first of them came', async () => {
    const k = setup();
    k.add(2);
    expect(k.waits()).toEqual([SEND_AFTER_MS]);
    expect(await k.tick()).toBe(SEND_AFTER_MS);
    expect(k.posts).toHaveLength(1);
    expect(k.posts[0]!.url).toBe(`${URL}/batch`);
    expect(k.posts[0]!.body).toEqual({
      v: 1,
      install: INSTALL,
      run: RUN,
      sent_at: '2026-12-01T10:01:00.000Z',
      app: APP,
      records: [record(0), record(1)],
    });
    expect(batchProblem(k.posts[0]!.body)).toBeNull();
    expect(k.state.sending).toBe(1);
    expect(k.store.waiting).toBe(0);
    expect(k.waits()).toEqual([]);
  });

  it('sends at once when the records fill a batch, and lets the rest wait their minute', async () => {
    const k = setup();
    k.add(2 * MAX_BATCH_RECORDS + 50);
    expect(k.waits()).toEqual([0]);
    await k.tick();
    expect(k.posts.map(p => p.body.records.length)).toEqual([MAX_BATCH_RECORDS, MAX_BATCH_RECORDS]);
    expect(k.posts[1]!.body.records[0]!.seq).toBe(MAX_BATCH_RECORDS);
    expect(k.waits()).toEqual([SEND_AFTER_MS]);
    await k.tick();
    expect(k.posts.map(p => p.body.records.length).at(-1)).toBe(50);
    expect(k.store.waiting).toBe(0);
  });

  it('holds back the record of something that has begun until it ends', async () => {
    const k = setup();
    k.add(1, seq => record(seq, { name: 'ai.request' }), true);
    expect(k.waits()).toEqual([]);
    k.store.add(RUN, record(0, { name: 'ai.request', ms: 4200 }));
    k.sender.wake();
    expect(await k.tick()).toBe(SEND_AFTER_MS);
    expect(k.posts[0]!.body.records).toEqual([record(0, { name: 'ai.request', ms: 4200 })]);
  });

  it('sends what a launch before left shortly after den-kit starts, with the den-kit it ran in', async () => {
    const directory = folder();
    const earlier = new UsageStore({ directory, app: { ...APP, version: '0.9.0' }, install });
    earlier.add(BEFORE, record(0));
    earlier.add(BEFORE, record(1, { name: 'ai.request' }), true);
    const k = setup({ directory });
    k.sender.start();
    expect(k.waits()).toEqual([START_AFTER_MS]);
    // A record that comes before then goes with it.
    k.add(1);
    expect(k.waits()).toEqual([START_AFTER_MS]);
    await k.tick();
    expect(k.posts.map(p => [p.body.run, p.body.app.version, p.body.records])).toEqual([
      // What began and never ended goes as it is.
      [BEFORE, '0.9.0', [record(0), record(1, { name: 'ai.request' })]],
      [RUN, '1.0.0', [record(0)]],
    ]);
    expect(k.waits()).toEqual([]);

    // Also when a record of the launch that runs came first.
    new UsageStore({ directory, app: APP, install }).add(BEFORE, record(0));
    const late = setup({ directory });
    late.add(1);
    expect(late.waits()).toEqual([SEND_AFTER_MS]);
    late.sender.start();
    expect(late.waits()).toEqual([START_AFTER_MS]);

    // With nothing left by a launch before, the records of this one wait their minute.
    const fresh = setup();
    fresh.sender.start();
    expect(fresh.waits()).toEqual([]);
    fresh.add(1);
    fresh.sender.start();
    expect(fresh.waits()).toEqual([SEND_AFTER_MS]);
  });

  it('lets what came while a batch was on its way wait its minute', async () => {
    const k = setup();
    k.replies.push('later');
    k.add(1);
    await k.tick();
    k.add(1);
    expect(k.waits()).toEqual([]);
    k.later[0]!({ status: 204 });
    await settle();
    expect(k.sent()).toEqual([[0]]);
    expect(k.waits()).toEqual([SEND_AFTER_MS]);
    await k.tick();
    expect(k.sent()).toEqual([[0], [1]]);
  });

  it('tries again after 1, 5 and 30 minutes and then every hour, with the same records', async () => {
    const k = setup();
    k.add(1);
    k.replies.push(new Error('offline'), 503, 429, 408, 404);
    expect(await k.tick()).toBe(SEND_AFTER_MS);
    for (const wait of [...RETRY_MS, RETRY_MS.at(-1)]) expect(await k.tick()).toBe(wait);
    expect(RETRY_MS).toEqual([60_000, 300_000, 1_800_000, 3_600_000]);
    expect(k.sent()).toEqual(Array(6).fill([0]));
    expect(k.state.sending).toBe(6);
    expect(new Set(k.posts.map(p => p.body.sent_at)).size).toBe(6);
    expect(k.store.waiting).toBe(0);
    expect(k.waits()).toEqual([]);
    // After a batch went, records wait their minute again.
    k.add(1);
    expect(k.waits()).toEqual([SEND_AFTER_MS]);
  });

  it('does not shorten the wait after a failure when records come', async () => {
    const k = setup();
    k.add(1);
    k.replies.push(503, 503);
    await k.tick();
    await k.tick();
    expect(k.waits()).toEqual([RETRY_MS[1]]);
    k.add(MAX_BATCH_RECORDS + 50);
    expect(k.waits()).toEqual([RETRY_MS[1]]);
    await k.tick();
    expect(k.posts.at(-1)!.body.records).toHaveLength(MAX_BATCH_RECORDS);
    expect(k.waits()).toEqual([SEND_AFTER_MS]);
  });

  it('waits as long as the receiver asks: no shorter than its own wait, and a day at most', async () => {
    const k = setup();
    k.add(1);
    k.replies.push(
      { status: 429, retryAfterMs: 2 * 60 * 60_000 },
      { status: 503, retryAfterMs: 1000 },
      { status: 503, retryAfterMs: 10 * DAY_MS },
    );
    await k.tick();
    expect(k.waits()).toEqual([2 * 60 * 60_000]);
    await k.tick();
    expect(k.waits()).toEqual([RETRY_MS[1]]);
    await k.tick();
    expect(k.waits()).toEqual([DAY_MS]);
  });

  it('lets go of a batch the receiver says is not one or is too large, and keeps it after any other answer', async () => {
    const k = setup();
    for (const status of [400, 413]) {
      k.add(1);
      k.replies.push(status);
      await k.tick();
      expect(k.store.waiting, String(status)).toBe(0);
      expect(k.waits(), String(status)).toEqual([]);
    }
    for (const status of [401, 403, 404, 500]) {
      const kept = setup();
      kept.add(1);
      kept.replies.push(status);
      await kept.tick();
      expect(kept.store.waiting, String(status)).toBe(1);
      expect(kept.waits(), String(status)).toEqual([RETRY_MS[0]]);
    }
  });

  it('lets go of records that make no batch, without sending them', async () => {
    const k = setup();
    k.add(1, seq => record(seq, { name: 'Not A Name' }));
    await k.tick();
    expect(k.posts).toEqual([]);
    expect(k.store.waiting).toBe(0);
    expect(k.waits()).toEqual([]);
  });

  it('sends fewer records in a batch when they are too large together', async () => {
    const stored = {
      run: RUN,
      app: APP,
      over: false,
      records: Array.from({ length: MAX_BATCH_RECORDS }, (_, seq) => large(seq)),
    };
    const body = batchBody(INSTALL, stored, new Date(START));
    expect(Buffer.byteLength(JSON.stringify({ records: stored.records }))).toBeGreaterThan(
      MAX_BATCH_BYTES,
    );
    expect(Buffer.byteLength(body.json!)).toBeLessThanOrEqual(MAX_BATCH_BYTES);
    expect(batchProblem(JSON.parse(body.json!))).toBeNull();
    expect(body.records).toEqual(stored.records.slice(0, 50));
    expect(
      batchBody(INSTALL, { ...stored, records: [record(0, { name: 'No' })] }, new Date(START)),
    ).toEqual({ json: null, records: [record(0, { name: 'No' })] });

    const k = setup();
    k.add(MAX_BATCH_RECORDS, large);
    await k.tick();
    expect(k.posts.map(p => p.body.records.length)).toEqual([50]);
    expect(k.posts[0]!.bytes).toBeLessThanOrEqual(MAX_BATCH_BYTES);
    expect(k.store.waiting).toBe(MAX_BATCH_RECORDS - 50);
    expect(k.waits()).toEqual([SEND_AFTER_MS]);
  });

  it('sends all that waits before den-kit closes, also what began and did not end', async () => {
    const directory = folder();
    new UsageStore({ directory, app: APP, install }).add(BEFORE, record(0));
    const k = setup({ directory });
    k.add(MAX_BATCH_RECORDS + 1);
    k.add(1, seq => record(seq, { name: 'ai.request' }), true);
    await k.sender.flush(1000);
    expect(k.posts.map(p => [p.body.run, p.body.records.length])).toEqual([
      [BEFORE, 1],
      [RUN, MAX_BATCH_RECORDS],
      [RUN, 2],
    ]);
    expect(k.posts[2]!.body.records[1]).toEqual(
      record(MAX_BATCH_RECORDS + 1, { name: 'ai.request' }),
    );
    expect(k.store.waiting).toBe(0);
    expect(k.waits()).toEqual([]);
  });

  it('gives up the last try after its time, and keeps what did not go for the next launch', async () => {
    const directory = folder();
    const k = setup({ directory });
    k.replies.push('later');
    k.add(1);
    const started = Date.now();
    await k.sender.flush(50);
    expect(Date.now() - started).toBeLessThan(1000);
    expect(k.posts).toHaveLength(1);
    expect(k.posts[0]!.signal.aborted).toBe(true);
    k.sender.dispose();
    expect(new UsageStore({ directory, app: APP, install }).next(10)).toMatchObject({
      run: RUN,
      over: true,
      records: [record(0)],
    });
  });

  it('waits for the batch on its way before the last try', async () => {
    const k = setup();
    k.replies.push('later');
    k.add(1);
    await k.tick();
    k.add(1);
    const flushed = k.sender.flush(1000);
    await settle();
    expect(k.sent()).toEqual([[0]]);
    k.later[0]!({ status: 204 });
    await flushed;
    expect(k.sent()).toEqual([[0], [1]]);
  });

  it('asks the receiver to forget an install until it takes the request', async () => {
    const k = setup({ install: null, forgetting: [INSTALL] });
    k.sender.start();
    expect(k.waits()).toEqual([START_AFTER_MS]);
    k.replies.push(new Error('offline'), 503, 400, { status: 429, retryAfterMs: DAY_MS }, 204);
    await k.tick();
    expect(k.posts[0]).toMatchObject({ url: `${URL}/forget`, body: { v: 1, install: INSTALL } });
    expect(Object.keys(k.posts[0]!.body)).toEqual(['v', 'install']);
    for (const wait of [RETRY_MS[0], RETRY_MS[1], RETRY_MS[2], DAY_MS]) {
      expect(k.state.forgetting).toEqual([INSTALL]);
      expect(await k.tick()).toBe(wait);
    }
    expect(k.posts).toHaveLength(5);
    expect(k.state.forgetting).toEqual([]);
    expect(k.state.sending).toBe(0);
    expect(k.waits()).toEqual([]);
  });

  it('asks to forget an install before it sends the records of the next', async () => {
    const other = '9d4e1b7a-2c3f-4a5b-8c6d-7e8f9a0b1c2d';
    const k = setup({ forgetting: [other] });
    k.add(1);
    await k.tick();
    expect(k.posts.map(p => [p.url, p.body.install])).toEqual([
      [`${URL}/forget`, other],
      [`${URL}/batch`, INSTALL],
    ]);
  });

  it('gives up what is on its way when usage data is turned off, and asks the receiver to forget', async () => {
    const k = setup();
    k.replies.push('later');
    k.add(1);
    await k.tick();
    // What desktop/analytics.ts does when the person turns usage data off.
    k.state.install = null;
    k.state.forgetting = [INSTALL];
    k.store.clear();
    k.sender.reset();
    expect(k.posts[0]!.signal.aborted).toBe(true);
    k.later[0]!({ status: 503 });
    await settle();
    // The batch that was given up is not tried again.
    expect(k.waits()).toEqual([0]);
    await k.tick();
    expect(k.posts).toHaveLength(2);
    expect(k.posts[1]).toMatchObject({ url: `${URL}/forget`, body: { v: 1, install: INSTALL } });
    expect(k.state.forgetting).toEqual([]);
    expect(k.waits()).toEqual([]);
  });

  it('starts the waits over when usage data is turned off after failures', async () => {
    const k = setup();
    k.add(1);
    k.replies.push(503, 503, 503);
    await k.tick();
    await k.tick();
    expect(k.waits()).toEqual([RETRY_MS[1]]);
    k.state.install = null;
    k.state.forgetting = [INSTALL];
    k.store.clear();
    k.sender.reset();
    expect(k.waits()).toEqual([0]);
    await k.tick();
    expect(k.posts.at(-1)!.url).toBe(`${URL}/forget`);
    expect(k.waits()).toEqual([RETRY_MS[0]]);
  });

  it('sends nothing while there is no install ID', async () => {
    const directory = folder();
    new UsageStore({ directory, app: APP, install }).add(BEFORE, record(0));
    const k = setup({ directory, install: null });
    k.sender.start();
    k.add(MAX_BATCH_RECORDS);
    expect(k.waits()).toEqual([]);
    await k.sender.flush(1000);
    expect(k.posts).toEqual([]);
  });

  it('sets no timer and gives up what is on its way once it is disposed', async () => {
    const k = setup();
    k.replies.push('later');
    k.add(1);
    await k.tick();
    k.sender.dispose();
    expect(k.posts[0]!.signal.aborted).toBe(true);
    k.later[0]!(new Error('aborted'));
    await settle();
    k.add(MAX_BATCH_RECORDS);
    k.sender.start();
    k.sender.reset();
    expect(k.waits()).toEqual([]);
    await k.sender.flush(1000);
    expect(k.posts).toHaveLength(1);
  });

  it('reads how long the receiver asks to wait, in seconds or as a date', () => {
    expect(retryAfterMs('120', START)).toBe(120_000);
    expect(retryAfterMs(' 5 ', START)).toBe(5000);
    expect(retryAfterMs('Tue, 01 Dec 2026 10:10:00 GMT', START)).toBe(600_000);
    for (const header of [null, '', '0', '-5', 'soon', 'Tue, 01 Dec 2026 09:00:00 GMT'])
      expect(retryAfterMs(header, START), String(header)).toBeUndefined();
  });
});
