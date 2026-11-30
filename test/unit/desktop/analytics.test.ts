// The desktop app's Analytics in the main process (desktop/analytics.ts): usage data only
// with the build's receiver and contact and the person's yes, the answers and the install's
// ID kept in the app's data folder, the records kept and sent with that ID, and what turning
// usage data off does to the records, to the ID and at the receiver.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import {
  DesktopAnalytics,
  osName,
  usageApp,
  usageConfig,
  type DesktopAnalyticsOptions,
} from '../../../desktop/analytics.ts';
import { RETRY_MS, SEND_AFTER_MS, START_AFTER_MS } from '../../../desktop/usage/sender.ts';
import { UsageStore } from '../../../desktop/usage/store.ts';
import { appProblem, type UsageBatch, type UsageRecord } from '../../../src/host/usage-batch.ts';

const URL = 'https://usage.example.com/v1';
const CONTACT = 'privacy@example.com';
const APP = { version: '1.0.0', os: 'macOS 26.2', arch: 'arm64', host: 'desktop' };
const RUN = '0b7d8a52-33f4-4e0b-9c44-1f1f6f0f2a10';
const NEXT = '5c1f2b6e-8a47-4d3c-b1f0-2e9d7a6c4b38';
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const record = (seq: number, more: Partial<UsageRecord> = {}): UsageRecord => ({
  seq,
  name: 'edit',
  at: '2026-12-01T10:23:00.000Z',
  props: {},
  ...more,
});
const settle = () => new Promise(r => setTimeout(r, 0));

function setup(
  options: Partial<DesktopAnalyticsOptions> = {},
  directory = mkdtempSync(join(tmpdir(), 'den-kit-analytics-')),
) {
  const scheduled: Array<{ ms: number; run: () => void; cleared: boolean }> = [];
  const posts: Array<{ url: string; body: UsageBatch; signal: AbortSignal }> = [];
  const replies: Array<number | Error> = [];
  const analytics = new DesktopAnalytics({
    directory,
    usageUrl: URL,
    contact: CONTACT,
    version: '1.0.0',
    os: 'macOS 26.2',
    arch: 'arm64',
    now: () => new Date('2026-12-01T10:23:45.678Z'),
    post: async (url, body, signal) => {
      posts.push({ url, body: JSON.parse(body), signal });
      const reply = replies.shift() ?? 204;
      if (reply instanceof Error) throw reply;
      return { status: reply };
    },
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
    ...options,
  });
  return {
    analytics,
    directory,
    posts,
    replies,
    /** The waits of the timers that are set. */
    waits: () => scheduled.filter(t => !t.cleared).map(t => t.ms),
    /** Lets the wait of the timer that is set pass; its wait. */
    tick: async () => {
      const timer = scheduled.find(t => !t.cleared);
      if (!timer) return null;
      timer.cleared = true;
      timer.run();
      await settle();
      return timer.ms;
    },
    kept: () => JSON.parse(readFileSync(join(directory, 'analytics.json'), 'utf8')),
    /** The files of the records that wait. */
    files: () => {
      const usage = join(directory, 'usage');
      return existsSync(usage) ? readdirSync(usage) : [];
    },
  };
}
/** An install whose person allowed usage data, with one batch gone out. */
async function sending(options: Partial<DesktopAnalyticsOptions> = {}) {
  const k = setup(options);
  k.analytics.choose({ usage: true });
  k.analytics.record(RUN, record(0));
  await k.tick();
  return { ...k, install: k.analytics.installId()! };
}

describe('desktop analytics', () => {
  it('offers usage data only with an https receiver and a contact address', () => {
    expect(usageConfig(URL, CONTACT)).toEqual({ usageUrl: URL, contact: CONTACT });
    // Requests go to the address with /batch or /forget after it.
    expect(usageConfig(`${URL}//`, CONTACT)?.usageUrl).toBe(URL);
    expect(usageConfig('https://usage.example.com', CONTACT)?.usageUrl).toBe(
      'https://usage.example.com',
    );
    for (const [url, contact] of [
      ['http://usage.example.com/v1', CONTACT],
      ['not a url', CONTACT],
      ['https://name:word@usage.example.com/v1', CONTACT],
      ['https://usage.example.com/v1?key=1', CONTACT],
      ['https://usage.example.com/v1#part', CONTACT],
      [URL, null],
      [URL, 'not an address'],
      [undefined, undefined],
    ])
      expect(usageConfig(url, contact), `${url} ${contact}`).toBeNull();
    const none = setup({ usageUrl: null });
    expect(none.analytics.kinds).toEqual([]);
    expect(none.analytics.runtime()).toBeNull();
    none.analytics.record(RUN, record(0));
    none.analytics.start();
    expect(none.waits()).toEqual([]);
    expect(setup().analytics.runtime()).toEqual({ kinds: ['usage'], contact: CONTACT });
  });

  it('keeps the answers and makes the install ID on a yes, and keeps both across launches', () => {
    const { analytics, directory, kept } = setup();
    expect(analytics.choice()).toEqual({});
    expect(analytics.installId()).toBeNull();
    analytics.choose({ usage: false });
    expect(analytics.installId()).toBeNull();
    analytics.choose({ usage: true });
    const install = analytics.installId();
    expect(install).toMatch(ID);
    expect(kept()).toEqual({
      choice: { usage: true },
      installId: install,
      sent: false,
      forgetting: [],
      dropped: 0,
    });
    expect(statSync(join(directory, 'analytics.json')).mode & 0o777).toBe(0o600);
    const again = setup({}, directory).analytics;
    expect(again.choice()).toEqual({ usage: true });
    expect(again.installId()).toBe(install);
  });

  it('refuses answers for kinds this build does not offer, and what is not a usage record', () => {
    const { analytics, files } = setup();
    for (const choice of [null, [], 'yes', { usage: 'yes' }, { crashes: true }, { other: true }])
      expect(() => analytics.choose(choice), JSON.stringify(choice)).toThrow('Invalid choice.');
    expect(analytics.choice()).toEqual({});
    analytics.choose({ usage: true });
    for (const [run, value, open] of [
      ['not an ID', record(0), false],
      [RUN, { ...record(0), props: { note: 'two words' } }, false],
      [RUN, { ...record(0), text: 'more' }, false],
      [RUN, 'edit', false],
      [RUN, record(0), 'yes'],
    ])
      expect(() => analytics.record(run, value, open), JSON.stringify(value)).toThrow(
        'Invalid record.',
      );
    expect(files()).toEqual([]);
  });

  it('keeps nothing and sends nothing before the person allows usage data', async () => {
    const k = setup();
    k.analytics.record(RUN, record(0));
    k.analytics.choose({ usage: false });
    k.analytics.record(RUN, record(1));
    k.analytics.start();
    await k.analytics.flush(1000);
    expect(k.files()).toEqual([]);
    expect(k.waits()).toEqual([]);
    expect(k.posts).toEqual([]);
  });

  it('keeps the records in the data folder, and sends them with the install ID and the den-kit they came from', async () => {
    const k = setup();
    k.analytics.choose({ usage: true });
    k.analytics.record(RUN, record(0));
    k.analytics.record(RUN, record(1, { name: 'ai.request' }), true);
    expect(k.files()).toEqual([`${RUN}.ndjson`]);
    expect(k.kept().sent).toBe(false);
    expect(await k.tick()).toBe(SEND_AFTER_MS);
    expect(k.posts).toHaveLength(1);
    expect(k.posts[0]!.url).toBe(`${URL}/batch`);
    expect(k.posts[0]!.body).toEqual({
      v: 1,
      install: k.analytics.installId(),
      run: RUN,
      sent_at: '2026-12-01T10:23:45.678Z',
      app: APP,
      // What has begun waits for the record of its end.
      records: [record(0)],
    });
    expect(k.kept().sent).toBe(true);
  });

  it('removes the waiting records, lets go of the ID and asks the receiver to forget it when usage data is turned off', async () => {
    const k = await sending();
    k.analytics.record(RUN, record(1));
    expect(k.files()).toEqual([`${RUN}.ndjson`]);
    k.analytics.choose({ usage: false });
    expect(k.files()).toEqual([]);
    expect(k.analytics.installId()).toBeNull();
    expect(k.kept()).toMatchObject({ installId: null, sent: false, forgetting: [k.install] });
    k.replies.push(503);
    expect(await k.tick()).toBe(0);
    expect(k.posts[1]).toEqual({
      url: `${URL}/forget`,
      body: { v: 1, install: k.install },
      signal: expect.anything(),
    });
    // The ID is kept until the receiver takes the request, also across launches.
    expect(k.kept().forgetting).toEqual([k.install]);
    k.analytics.dispose();
    const next = setup({}, k.directory);
    next.analytics.start();
    expect(await next.tick()).toBe(START_AFTER_MS);
    expect(next.posts[0]!.body).toEqual({ v: 1, install: k.install });
    expect(next.kept().forgetting).toEqual([]);
    expect(next.waits()).toEqual([]);
    // Records made after the no are dropped.
    next.analytics.record(NEXT, record(0));
    expect(next.files()).toEqual([]);
  });

  it('makes a new ID when usage data is allowed again', async () => {
    const k = await sending();
    k.analytics.choose({ usage: false });
    k.analytics.choose({ usage: true });
    const install = k.analytics.installId();
    expect(install).toMatch(ID);
    expect(install).not.toBe(k.install);
    expect(k.kept()).toMatchObject({ installId: install, sent: false, forgetting: [k.install] });
    k.analytics.record(NEXT, record(0));
    await k.tick();
    expect(k.posts.slice(1).map(p => [p.url, p.body.install])).toEqual([
      [`${URL}/forget`, k.install],
      [`${URL}/batch`, install],
    ]);
  });

  it('asks nothing of the receiver about an ID that no batch went out with', () => {
    const k = setup();
    k.analytics.choose({ usage: true });
    k.analytics.record(RUN, record(0));
    k.analytics.choose({ usage: false });
    expect(k.files()).toEqual([]);
    expect(k.kept()).toMatchObject({ installId: null, forgetting: [] });
    expect(k.waits()).toEqual([]);
  });

  it('gives up the batch on its way when usage data is turned off', async () => {
    let answer!: (status: number) => void;
    const signals: AbortSignal[] = [];
    const urls: string[] = [];
    const k = setup({
      post: (url, _body, signal) => {
        urls.push(url);
        signals.push(signal);
        return new Promise(resolve => (answer = status => resolve({ status })));
      },
    });
    k.analytics.choose({ usage: true });
    const install = k.analytics.installId();
    k.analytics.record(RUN, record(0));
    await k.tick();
    k.analytics.choose({ usage: false });
    expect(signals[0]!.aborted).toBe(true);
    // The receiver may have the batch: it is asked to forget the ID.
    expect(k.kept().forgetting).toEqual([install]);
    answer(503);
    await settle();
    expect(k.waits()).toEqual([0]);
    await k.tick();
    expect(urls).toEqual([`${URL}/batch`, `${URL}/forget`]);
    answer(503);
    await settle();
    expect(k.waits()).toEqual([RETRY_MS[0]]);
  });

  it('sends what waited since the last launch shortly after den-kit starts', async () => {
    const first = setup();
    first.analytics.choose({ usage: true });
    first.analytics.record(RUN, record(0));
    first.analytics.record(RUN, record(1, { name: 'ai.request' }), true);
    first.analytics.dispose();
    const next = setup({ version: '1.1.0' }, first.directory);
    next.analytics.record(NEXT, record(0));
    next.analytics.start();
    expect(await next.tick()).toBe(START_AFTER_MS);
    expect(next.posts.map(p => [p.body.run, p.body.app.version, p.body.records])).toEqual([
      [RUN, '1.0.0', [record(0), record(1, { name: 'ai.request' })]],
      [NEXT, '1.1.0', [record(0)]],
    ]);
    expect(next.files()).toEqual([`${NEXT}.ndjson`]);
  });

  it('removes what an earlier launch left when usage data is not allowed', () => {
    const directory = mkdtempSync(join(tmpdir(), 'den-kit-analytics-'));
    new UsageStore({
      directory: join(directory, 'usage'),
      app: APP,
      install: () => '3f2c8f8e-6c1d-4b7a-9a52-0d2f4e6a8c10',
    }).add(RUN, record(0));
    const k = setup({}, directory);
    expect(k.files()).toEqual([]);
    k.analytics.start();
    expect(k.waits()).toEqual([]);
  });

  it('counts the records let go of unsent because too many waited, and says the count once', () => {
    const k = setup({ maxStored: 2 });
    k.analytics.choose({ usage: true });
    for (let seq = 0; seq < 5; seq++) k.analytics.record(RUN, record(seq));
    expect(k.kept().dropped).toBe(3);
    // The count outlasts den-kit.
    const next = setup({ maxStored: 1 }, k.directory);
    expect(next.analytics.dropped()).toBe(4);
    expect(next.analytics.dropped()).toBe(0);
    expect(next.kept().dropped).toBe(0);
  });

  it('reads past a damaged file: nothing answered, nothing sent', () => {
    const directory = mkdtempSync(join(tmpdir(), 'den-kit-analytics-'));
    writeFileSync(join(directory, 'analytics.json'), '{"choice":');
    const { analytics } = setup({}, directory);
    expect(analytics.choice()).toEqual({});
    expect(analytics.installId()).toBeNull();
  });

  it('keeps only what it knows of a file it did not write', async () => {
    const write = (kept: unknown) => {
      const directory = mkdtempSync(join(tmpdir(), 'den-kit-analytics-'));
      mkdirSync(directory, { recursive: true });
      writeFileSync(join(directory, 'analytics.json'), JSON.stringify(kept));
      return setup({}, directory);
    };
    // Allowed usage data always has an ID to go out with.
    const allowed = write({
      choice: { usage: true, other: true },
      installId: 'not an ID',
      sent: 'yes',
      forgetting: ['x', id(1), id(1), 7],
      dropped: -4,
    });
    expect(allowed.analytics.choice()).toEqual({ usage: true });
    expect(allowed.analytics.installId()).toMatch(ID);
    expect(allowed.kept()).toMatchObject({ sent: false, forgetting: [id(1)], dropped: 0 });
    // An ID kept beside a no is not used.
    const refused = write({ choice: { usage: false }, installId: id(2), sent: true });
    expect(refused.analytics.installId()).toBeNull();
    // The receiver is asked about the last 50 IDs at most.
    const many = write({ choice: {}, forgetting: Array.from({ length: 60 }, (_, n) => id(n)) });
    many.analytics.start();
    await many.tick();
    expect(many.posts.map(p => (p.body as { install: string }).install)).toEqual(
      Array.from({ length: 50 }, (_, n) => id(n + 10)),
    );
  });

  it('gives up on the last try before quitting after its time', async () => {
    const { analytics } = setup({ post: () => new Promise(() => {}) });
    analytics.choose({ usage: true });
    analytics.record(RUN, record(0));
    const started = Date.now();
    await analytics.flush(50);
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('says which den-kit a launch ran in with only what a batch may hold', () => {
    expect(usageApp('1.0.0', 'macOS 26.2', 'arm64')).toEqual(APP);
    expect(
      usageApp(
        '1.2.3-beta.1+build 7',
        'Linux 6.8.0-45-generic #45~22.04.1-Ubuntu SMP x86_64',
        'x86/64',
      ),
    ).toEqual({
      version: '1.2.3-beta.1+build7',
      os: 'Linux 6.8.0-45-generic 4522.04.1-Ubuntu SMP',
      arch: 'x8664',
      host: 'desktop',
    });
    expect(usageApp('', '  ', '')).toEqual({
      version: '0',
      os: 'unknown',
      arch: 'unknown',
      host: 'desktop',
    });
    for (const text of [
      '',
      ' ',
      'a'.repeat(200),
      'ö ü',
      'a b c d e f',
      `${'a'.repeat(47)} b`,
      '{"x":1}',
    ])
      expect(appProblem(usageApp(text, text, text)), text).toBeNull();
  });

  it('names the OS as people know it', () => {
    expect(osName('darwin', '26.2.0')).toBe('macOS 26.2');
    expect(osName('win32', '10.0.26100')).toBe('Windows 10.0.26100');
    expect(osName('linux', '6.8.0')).toBe('Linux 6.8');
  });
});
