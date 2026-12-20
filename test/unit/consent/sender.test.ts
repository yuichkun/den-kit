// Sending the records that wait: when a request is made, what it carries, and what each answer
// of the receiver does to the records and to the next request.
import { expect, it } from 'vite-plus/test';
import { QUEUE_LIMITS, QUEUE_PREFIX } from '../../../consent/queue.ts';
import { SEND, Sender } from '../../../consent/sender.ts';
import { clock, id, ids, memory, record, service, settle } from './fakes.ts';

const run = { install: id(101), run: id(201), app: { version: '1.0.0', host: 'web' } };

function setup(initial: Record<string, string> = {}) {
  const store = memory(initial);
  const time = clock();
  const api = service();
  const seen = {
    dropped: [] as number[],
    refused: [] as number[],
    stopped: [] as (readonly string[] | '*')[],
    accountOff: 0,
    ours: (install: string) => install !== id(999),
  };
  const sender = new Sender({
    storage: store.storage,
    now: time.now,
    later: time.later,
    uuid: ids(),
    fetch: (path, init) => api.account.fetch(path, init),
    ours: install => seen.ours(install),
    dropped: count => seen.dropped.push(count),
    refused: count => seen.refused.push(count),
    stopped: off => seen.stopped.push(off),
    accountOff: () => seen.accountOff++,
  });
  const waiting = () =>
    [...store.records.keys()].filter(key => key.startsWith(QUEUE_PREFIX)).length;
  return { ...store, time, api, seen, sender, waiting };
}

it('sends what waits a minute after the first record, as one batch of the run', async () => {
  const { sender, api, time, waiting } = setup();
  sender.begin(run);
  sender.take(record(0));
  await time.advance(SEND.afterMs - 1);
  sender.take(record(1));
  expect(api.sent).toEqual([]);
  expect(waiting()).toBe(1);
  await time.advance(1);
  expect(api.sent).toEqual([
    {
      path: '/v1/usage/batch',
      method: 'POST',
      body: { v: 1, ...run, sent_at: time.now(), records: [record(0), record(1)] },
      keepalive: false,
      // Text with no content type of its own, which a browser sends to another origin without asking first.
      type: null,
    },
  ]);
  await sender.keep();
  expect(waiting()).toBe(0);
  // Nothing waits: no request is made until the next record.
  await time.advance(10 * SEND.afterMs);
  expect(api.sent).toHaveLength(1);
  sender.take(record(2));
  await time.advance(SEND.afterMs);
  expect(api.batches()[1].body.records).toEqual([record(2)]);
});

it('sends a full chunk at once', async () => {
  const { sender, api } = setup();
  sender.begin(run);
  for (let seq = 0; seq < QUEUE_LIMITS.chunkRecords; seq++) sender.take(record(seq));
  await settle();
  expect(api.batches().map(batch => batch.body.records.length)).toEqual([
    QUEUE_LIMITS.chunkRecords,
  ]);
});

it('keeps the records when a request gets no answer, and waits longer after each failure', async () => {
  const { sender, api, time, waiting } = setup();
  let down = true;
  api.state.answer = () => {
    if (down) throw new TypeError('Failed to fetch');
    return null;
  };
  sender.begin(run);
  sender.take(record(0));
  await time.advance(SEND.afterMs);
  expect(api.sent).toHaveLength(1);
  expect(sender.unsure.has(run.install)).toBe(true);
  expect(waiting()).toBe(1);
  await time.advance(SEND.retryMs - 1);
  expect(api.sent).toHaveLength(1);
  await time.advance(1);
  expect(api.sent).toHaveLength(2);
  await time.advance(2 * SEND.retryMs - 1);
  expect(api.sent).toHaveLength(2);
  await time.advance(1);
  expect(api.sent).toHaveLength(3);
  // The wait stops growing at its longest.
  await time.advance(24 * 60 * 60_000);
  const before = api.sent.length;
  await time.advance(SEND.longestRetryMs);
  expect(api.sent).toHaveLength(before + 1);
  // The receiver is back: what waited is sent, then what was taken meanwhile, and the wait starts over.
  down = false;
  sender.take(record(1));
  await time.advance(SEND.longestRetryMs);
  expect(
    api
      .batches()
      .slice(-2)
      .map(batch => batch.body.records),
  ).toEqual([[record(0)], [record(1)]]);
  await sender.keep();
  expect(waiting()).toBe(0);
  sender.take(record(2));
  await time.advance(SEND.afterMs);
  expect(api.batches().at(-1)!.body.records).toEqual([record(2)]);
});

it('sends a chunk that filled while it waited after a failure, once the wait is over', async () => {
  const { sender, api, time, waiting } = setup();
  let down = true;
  api.state.answer = () => (down ? api.json(503, {}) : null);
  sender.begin(run);
  sender.take(record(0));
  await time.advance(SEND.afterMs);
  down = false;
  for (let seq = 1; seq <= QUEUE_LIMITS.chunkRecords; seq++) sender.take(record(seq));
  await settle();
  // A full chunk is not sent before the wait is over.
  expect(api.sent).toHaveLength(1);
  await time.advance(SEND.retryMs);
  expect(api.batches().map(batch => batch.body.records.length)).toEqual([
    1,
    1,
    QUEUE_LIMITS.chunkRecords,
  ]);
  await sender.keep();
  expect(waiting()).toBe(0);
});

it.each([
  [500, { error: 'server_error' }],
  [501, { error: 'unsupported_version' }],
  [404, { error: 'not_found' }],
  [403, {}],
  [200, { ok: true }],
])('keeps the records when the answer is %s %o', async (status, body) => {
  const { sender, api, time, seen } = setup();
  api.state.answer = () => api.json(status, body);
  sender.begin(run);
  sender.take(record(0));
  await time.advance(SEND.afterMs);
  await time.advance(SEND.retryMs);
  expect(api.batches().map(batch => batch.body.records)).toEqual([[record(0)], [record(0)]]);
  expect(seen).toMatchObject({ refused: [], stopped: [], accountOff: 0 });
});

it.each([
  [400, 'invalid_request'],
  [413, 'too_large'],
])('lets go of a batch the receiver refuses (%s %s), and goes on', async (status, error) => {
  const { sender, api, time, seen, waiting } = setup();
  api.state.answer = request =>
    request.body.records[0].seq === 0 ? api.json(status, { error }) : null;
  sender.begin(run);
  sender.take(record(0));
  sender.take(record(1));
  await sender.flush();
  expect(seen.refused).toEqual([2]);
  expect(waiting()).toBe(0);
  sender.take(record(2));
  await time.advance(SEND.afterMs);
  expect(api.batches().at(-1)!.body.records).toEqual([record(2)]);
});

it('sends no record that came to wait too long while den-kit stayed open', async () => {
  const { sender, api, time, seen, waiting } = setup();
  // No request is answered for as long as a record may wait.
  api.state.answer = () => Promise.reject(new Error('offline'));
  sender.begin(run);
  sender.take(record(0));
  await time.advance(QUEUE_LIMITS.ageMs - 1);
  expect(api.batches().length).toBeGreaterThan(1);
  expect(seen.dropped).toEqual([]);
  await time.advance(1);
  const asked = api.batches().length;
  api.state.answer = null;
  await sender.flush();
  expect(api.batches()).toHaveLength(asked);
  expect(seen.dropped).toEqual([1]);
  expect(waiting()).toBe(0);
  // What is recorded from now on is sent as before.
  sender.take(record(1));
  await time.advance(SEND.afterMs);
  expect(api.batches().at(-1)!.body.records).toEqual([record(1)]);
});

it('stops for an account whose answer is no: its records are let go and the account is asked', async () => {
  const { sender, api, seen, waiting } = setup();
  api.state.signedIn = true;
  api.state.consent = { usage: false, crashes: false, version: 1 };
  sender.begin(run);
  sender.take(record(0));
  sender.begin({ ...run, install: id(102), run: id(202) });
  sender.take(record(0));
  await sender.flush();
  expect(seen.accountOff).toBe(2);
  expect(api.batches()).toHaveLength(2);
  expect(waiting()).toBe(0);
});

it('waits as long as the receiver says when a daily limit is reached', async () => {
  const { sender, api, time } = setup();
  let full = true;
  api.state.answer = () =>
    full ? api.json(429, { error: 'limit_reached' }, { 'Retry-After': '7200' }) : null;
  sender.begin(run);
  sender.take(record(0));
  await time.advance(SEND.afterMs);
  full = false;
  await time.advance(7200_000 - 1);
  expect(api.sent).toHaveLength(1);
  await time.advance(1);
  expect(api.batches().map(batch => batch.body.records)).toEqual([[record(0)], [record(0)]]);
});

it('tells which record names the receiver has stopped, each time it answers', async () => {
  const { sender, api, time, seen } = setup();
  api.state.off = ['value.set'];
  sender.begin(run);
  sender.take(record(0));
  await time.advance(SEND.afterMs);
  api.state.off = [];
  sender.take(record(1));
  await time.advance(SEND.afterMs);
  expect(seen.stopped).toEqual([['value.set'], []]);
});

it('asks the receiver what it has stopped with a batch of no records', async () => {
  const { sender, api, seen } = setup();
  api.state.off = '*';
  expect(await sender.ask(run)).toBe('*');
  api.state.off = ['value.set'];
  expect(await sender.ask(run)).toEqual(['value.set']);
  expect(api.batches().map(batch => batch.body.records)).toEqual([[], []]);
  expect(seen.stopped).toEqual(['*', ['value.set']]);
  api.state.answer = () => api.json(503, {});
  expect(await sender.ask(run)).toBeNull();
});

it('sends what an earlier run left when it opens, and nothing of an install that is not ours', async () => {
  const first = setup();
  first.api.state.answer = () => api503(first);
  first.sender.begin(run);
  first.sender.take(record(0));
  first.sender.begin({ ...run, install: id(999), run: id(202) });
  first.sender.take(record(0));
  await first.sender.keep();
  expect(first.waiting()).toBe(2);

  const next = setup(Object.fromEntries(first.records));
  await next.sender.open();
  await settle();
  expect(next.api.batches().map(batch => [batch.body.install, batch.body.run])).toEqual([
    [id(101), id(201)],
  ]);
  await next.sender.keep();
  expect(next.waiting()).toBe(0);
});
const api503 = ({ api }: ReturnType<typeof setup>) => api.json(503, {});

it('sends everything in requests the browser finishes as the page goes away, and each record taken after that', async () => {
  const { sender, api, waiting } = setup();
  sender.begin(run);
  sender.take(record(0));
  sender.leave(true);
  // What den-kit records as it closes: all of one turn goes in one request.
  sender.take(record(1));
  sender.take(record(2));
  await settle();
  expect(api.batches().map(batch => [batch.keepalive, batch.body.records])).toEqual([
    [true, [record(0)]],
    [true, [record(1), record(2)]],
  ]);
  await sender.keep();
  expect(waiting()).toBe(0);
});

it('has what was not sent as the page went away in the storage for the next run', async () => {
  const { sender, api, records } = setup();
  api.state.answer = () => {
    throw new TypeError('Failed to fetch');
  };
  sender.begin(run);
  sender.take(record(0));
  sender.leave(true);
  sender.take(record(1));
  await settle();
  const kept = [...records.values()].map(text => JSON.parse(text).records);
  expect(kept).toEqual([[record(0)], [record(1)]]);
});

it('goes back to sending once a minute when the page is shown again', async () => {
  const { sender, api, time } = setup();
  sender.begin(run);
  sender.leave(true);
  sender.leave(false);
  sender.take(record(0));
  await settle();
  expect(api.sent).toEqual([]);
  await time.advance(SEND.afterMs);
  expect(api.batches().map(batch => batch.keepalive)).toEqual([false]);
});

it('tries at once when the host asks, also while it waits after a failure', async () => {
  const { sender, api, time, waiting } = setup();
  let down = true;
  api.state.answer = () => (down ? api.json(503, {}) : null);
  sender.begin(run);
  sender.take(record(0));
  await time.advance(SEND.afterMs);
  down = false;
  sender.take(record(1));
  await sender.flush();
  expect(api.batches().map(batch => batch.body.records)).toEqual([
    [record(0)],
    [record(0)],
    [record(1)],
  ]);
  expect(waiting()).toBe(0);
});

it('goes on sending after the host asked while nothing waited', async () => {
  const { sender, api, time } = setup();
  sender.begin(run);
  await sender.flush();
  sender.take(record(0));
  await time.advance(SEND.afterMs);
  expect(api.batches().map(batch => batch.body.records)).toEqual([[record(0)]]);
});

it('lets go of what an earlier run left as well when it is cleared before that was read', async () => {
  const first = setup();
  first.api.state.answer = () => api503(first);
  first.sender.begin(run);
  first.sender.take(record(0));
  await first.sender.keep();
  expect(first.waiting()).toBe(1);

  const next = setup(Object.fromEntries(first.records));
  await next.sender.clear();
  expect(next.waiting()).toBe(0);
  await next.sender.open();
  await next.time.advance(10 * SEND.afterMs);
  expect(next.api.sent).toEqual([]);
});

it('lets go of what an earlier run left when it is cleared while that is read, and sends none of it', async () => {
  const first = setup();
  first.api.state.answer = () => api503(first);
  first.sender.begin(run);
  first.sender.take(record(0));
  await first.sender.keep();

  const next = setup(Object.fromEntries(first.records));
  void next.sender.open();
  await next.sender.clear();
  await next.time.advance(10 * SEND.afterMs);
  expect(next.api.sent).toEqual([]);
  expect(next.waiting()).toBe(0);
});

it('settles a clearing only when no request is on its way, and sends nothing after it', async () => {
  const { sender, api, time, waiting } = setup();
  let answer: (response: Response) => void = () => {};
  api.state.answer = () => new Promise<Response>(resolve => (answer = resolve));
  sender.begin(run);
  sender.take(record(0));
  await time.advance(SEND.afterMs);
  sender.take(record(1));
  let cleared = false;
  void sender.clear().then(() => (cleared = true));
  await settle();
  expect(cleared).toBe(false);
  answer(api.json(200, { accepted: 1 }));
  await settle();
  expect(cleared).toBe(true);
  await time.advance(10 * SEND.afterMs);
  expect(api.sent).toHaveLength(1);
  expect(waiting()).toBe(0);
});
