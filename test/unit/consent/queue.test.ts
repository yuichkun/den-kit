// The records that wait to be sent: kept in the host's storage in chunks, read again by the
// next run, and let go when too many wait or one has waited too long.
import { expect, it } from 'vite-plus/test';
import { Queue, QUEUE_LIMITS, QUEUE_PREFIX } from '../../../consent/queue.ts';
import { clock, id, ids, memory, record, settle } from './fakes.ts';

function setup(initial: Record<string, string> = {}, start?: number) {
  const store = memory(initial);
  const time = clock(start);
  const dropped: number[] = [];
  const queue = new Queue({
    storage: store.storage,
    now: time.now,
    later: time.later,
    uuid: ids(),
    dropped: count => dropped.push(count),
  });
  return { ...store, time, queue, dropped };
}
const run = { install: id(101), run: id(201), app: { version: '1.0.0' } };
const chunks = (records: Map<string, string>) =>
  [...records].filter(([key]) => key.startsWith(QUEUE_PREFIX)).map(([, text]) => JSON.parse(text));

it('writes a chunk a moment after its first record, and removes it once it is sent', async () => {
  const { queue, records, time } = setup();
  queue.begin(run);
  expect(queue.add(record(0))).toBe(false);
  queue.add(record(1));
  await settle();
  expect(records.size).toBe(0);
  await time.advance(QUEUE_LIMITS.keepAfterMs);
  expect(chunks(records)).toEqual([{ ...run, records: [record(0), record(1)] }]);
  const { key, chunk } = queue.oldest()!;
  expect(chunk.records).toHaveLength(2);
  queue.remove(key);
  await queue.keep();
  expect(records.size).toBe(0);
  expect(queue.waiting).toBe(0);
});

it('takes no record without a run', () => {
  const { queue } = setup();
  queue.add(record(0));
  queue.begin(run);
  queue.end();
  queue.add(record(1));
  expect(queue.waiting).toBe(0);
});

it('starts another chunk when one is full, and after the one before is taken to be sent', async () => {
  const { queue, records } = setup();
  queue.begin(run);
  for (let seq = 0; seq < QUEUE_LIMITS.chunkRecords - 1; seq++)
    expect(queue.add(record(seq))).toBe(false);
  expect(queue.add(record(QUEUE_LIMITS.chunkRecords - 1))).toBe(true);
  queue.add(record(QUEUE_LIMITS.chunkRecords));
  await queue.keep();
  expect(chunks(records).map(chunk => chunk.records.length)).toEqual([
    QUEUE_LIMITS.chunkRecords,
    1,
  ]);
  // The second chunk is taken to be sent: the next record is not added to what is on its way.
  queue.remove(queue.oldest()!.key);
  const second = queue.oldest()!;
  queue.add(record(QUEUE_LIMITS.chunkRecords + 1));
  expect(second.chunk.records).toHaveLength(1);
  expect(queue.all()).toHaveLength(2);
});

it('keeps a chunk small enough to be sent as the page goes away', () => {
  const { queue } = setup();
  queue.begin(run);
  const props = Object.fromEntries(
    Array.from({ length: 32 }, (_, n) => [`key_${n}`, 'w'.repeat(48)]),
  );
  for (let seq = 0; seq < 60; seq++) queue.add(record(seq, 'work.state', { props }));
  for (const { chunk } of queue.all())
    expect(JSON.stringify(chunk.records).length).toBeLessThanOrEqual(QUEUE_LIMITS.chunkChars);
  expect(queue.all().length).toBeGreaterThan(1);
});

it('reads what an earlier run left, oldest first, and sends it before its own records', async () => {
  const first = setup();
  first.queue.begin(run);
  first.queue.add(record(0));
  await first.queue.keep();
  await first.time.advance(1000);
  first.queue.begin({ ...run, run: id(202) });
  first.queue.add(record(0));
  await first.queue.keep();

  const next = setup(Object.fromEntries(first.records), first.time.now() + 60_000);
  next.queue.begin({ ...run, run: id(203) });
  next.queue.add(record(0));
  await next.queue.read(() => true);
  expect(next.queue.all().map(({ chunk }) => chunk.run)).toEqual([id(201), id(202), id(203)]);
  expect(next.queue.waiting).toBe(3);
});

it('lets go of what it cannot read, of records that are not records, and of installs that are not ours', async () => {
  const stamp = String(Date.UTC(2026, 11, 19, 11)).padStart(13, '0');
  const { queue, records, dropped } = setup({
    [`${QUEUE_PREFIX}${stamp}-a`]: '{',
    [`${QUEUE_PREFIX}${stamp}-b`]: JSON.stringify({ ...run, records: [record(0), { seq: 'x' }] }),
    [`${QUEUE_PREFIX}${stamp}-c`]: JSON.stringify({
      ...run,
      install: id(102),
      records: [record(0)],
    }),
    [`${QUEUE_PREFIX}${stamp}-d`]: JSON.stringify({ ...run, records: [] }),
    'den-kit:consent': '{}',
  });
  await queue.read(install => install === id(101));
  await queue.keep();
  expect(queue.all().map(({ chunk }) => chunk.records)).toEqual([[record(0)]]);
  expect([...records.keys()]).toEqual([`${QUEUE_PREFIX}${stamp}-b`, 'den-kit:consent']);
  expect(dropped).toEqual([]);
});

it('lets go of a chunk that has waited too long, and says how many records that was', async () => {
  const old = String(Date.UTC(2026, 11, 19, 12) - QUEUE_LIMITS.ageMs - 1).padStart(13, '0');
  const fresh = String(Date.UTC(2026, 11, 19, 12) - QUEUE_LIMITS.ageMs + 60_000).padStart(13, '0');
  const { queue, records, dropped } = setup({
    [`${QUEUE_PREFIX}${old}-a`]: JSON.stringify({ ...run, records: [record(0), record(1)] }),
    [`${QUEUE_PREFIX}${fresh}-b`]: JSON.stringify({ ...run, records: [record(2)] }),
  });
  await queue.read(() => true);
  await queue.keep();
  expect(dropped).toEqual([2]);
  expect([...records.keys()]).toEqual([`${QUEUE_PREFIX}${fresh}-b`]);
});

it('lets go of a chunk that came to wait too long while den-kit stayed open, before it is taken to be sent', async () => {
  const days = (n: number) => n * 24 * 60 * 60 * 1000;
  const { queue, records, dropped, time } = setup();
  queue.begin(run);
  queue.add(record(0));
  queue.add(record(1));
  // The chunk is taken to be sent and stays, so the record that comes ten days later begins another.
  expect(queue.oldest()!.chunk.records).toHaveLength(2);
  await time.advance(days(10));
  queue.add(record(2));
  await queue.keep();
  expect(chunks(records)).toHaveLength(2);
  // Now the first has waited as long as a record may, and the second for ten days less.
  await time.advance(QUEUE_LIMITS.ageMs - days(10));
  expect(queue.oldest()!.chunk.records).toEqual([record(2)]);
  expect(dropped).toEqual([2]);
  expect(queue.waiting).toBe(1);
  await queue.keep();
  expect(chunks(records)).toEqual([{ ...run, records: [record(2)] }]);
});

it('lets go of the chunks that have waited too long when all are taken to be sent', async () => {
  const { queue, records, dropped, time } = setup();
  queue.begin(run);
  queue.add(record(0));
  await time.advance(QUEUE_LIMITS.ageMs - 1);
  expect(queue.all()).toHaveLength(1);
  await time.advance(1);
  expect(queue.all()).toEqual([]);
  expect(dropped).toEqual([1]);
  expect(queue.waiting).toBe(0);
  await queue.keep();
  expect(records.size).toBe(0);
});

it('lets go of the oldest chunks when too many records wait', async () => {
  const { queue, dropped, records } = setup();
  queue.begin(run);
  const total = QUEUE_LIMITS.records + QUEUE_LIMITS.chunkRecords;
  for (let seq = 0; seq < total; seq++) queue.add(record(seq));
  expect(queue.waiting).toBeLessThanOrEqual(QUEUE_LIMITS.records);
  expect(dropped.reduce((sum, count) => sum + count, 0)).toBe(total - queue.waiting);
  expect(queue.oldest()!.chunk.records[0].seq).toBe(total - queue.waiting);
  await queue.keep();
  expect(chunks(records).reduce((sum, chunk) => sum + chunk.records.length, 0)).toBe(queue.waiting);
});

it('lets go of the records of one install, or of all', async () => {
  const { queue, records } = setup();
  queue.begin(run);
  queue.add(record(0));
  queue.begin({ ...run, install: id(102), run: id(202) });
  queue.add(record(0));
  await queue.keep();
  queue.clear(id(101));
  expect(queue.all().map(({ chunk }) => chunk.install)).toEqual([id(102)]);
  queue.clear();
  await queue.keep();
  expect(queue.waiting).toBe(0);
  expect(records.size).toBe(0);
});

it('lets go of the records whose names the receiver has stopped', async () => {
  const { queue, records } = setup();
  queue.begin(run);
  queue.add(record(0, 'value.set'));
  queue.add(record(1, 'view.show'));
  queue.add(record(2, 'value.set'));
  await queue.keep();
  expect(queue.strip(['value.set'])).toBe(2);
  expect(queue.waiting).toBe(1);
  await queue.keep();
  expect(chunks(records)).toEqual([{ ...run, records: [record(1, 'view.show')] }]);
  expect(queue.strip(['view.show'])).toBe(1);
  await queue.keep();
  expect(records.size).toBe(0);
  // The run goes on in a chunk of its own.
  queue.add(record(3));
  expect(queue.all()).toHaveLength(1);
});

it('goes on in memory when the storage refuses a write', async () => {
  const { queue, failing, records } = setup();
  failing.add('write');
  queue.begin(run);
  queue.add(record(0));
  await queue.keep();
  expect(records.size).toBe(0);
  expect(queue.oldest()!.chunk.records).toEqual([record(0)]);
});
