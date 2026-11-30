// The usage records that wait to be sent (desktop/usage/store.ts): a file for each launch
// that outlasts den-kit, what of a launch may go while it runs and once it is over, and the
// oldest let go of when too many wait.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vite-plus/test';
import { UsageStore, type UsageStoreOptions } from '../../../desktop/usage/store.ts';
import type { UsageApp, UsageRecord } from '../../../src/host/usage-batch.ts';

const APP: UsageApp = { version: '1.0.0', os: 'macOS 26.2', arch: 'arm64', host: 'desktop' };
const INSTALL = '3f2c8f8e-6c1d-4b7a-9a52-0d2f4e6a8c10';
const RUN = '0b7d8a52-33f4-4e0b-9c44-1f1f6f0f2a10';
const NEXT = '5c1f2b6e-8a47-4d3c-b1f0-2e9d7a6c4b38';
const record = (seq: number, more: Partial<UsageRecord> = {}): UsageRecord => ({
  seq,
  name: 'edit',
  at: `2026-12-01T10:00:${String(seq % 60).padStart(2, '0')}.000Z`,
  props: {},
  ...more,
});
const folder = () => join(mkdtempSync(join(tmpdir(), 'den-kit-usage-')), 'usage');
const open = (directory: string, options: Partial<UsageStoreOptions> = {}) =>
  new UsageStore({ directory, app: APP, install: () => INSTALL, ...options });
const lines = (directory: string, run: string) =>
  readFileSync(join(directory, `${run}.ndjson`), 'utf8')
    .trimEnd()
    .split('\n')
    .map(line => JSON.parse(line));
const seqs = (store: UsageStore) => store.next(1000)?.records.map(r => r.seq) ?? [];

describe('the usage records that wait', () => {
  it('keeps the records of a launch in a file of its own, which only the person can read', () => {
    const directory = folder();
    const store = open(directory);
    expect(existsSync(directory)).toBe(false);
    store.add(RUN, record(0));
    store.add(RUN, record(1, { name: 'ai.request' }), true);
    expect(lines(directory, RUN)).toEqual([
      { v: 1, run: RUN, install: INSTALL, app: APP },
      { r: record(0) },
      { r: record(1, { name: 'ai.request' }), open: true },
    ]);
    expect(statSync(directory).mode & 0o777).toBe(0o700);
    expect(statSync(join(directory, `${RUN}.ndjson`)).mode & 0o777).toBe(0o600);
    expect(store.waiting).toBe(2);
  });

  it('holds back what has begun until the record of its end takes its place', () => {
    const store = open(folder());
    store.add(RUN, record(0, { name: 'ai.request' }), true);
    store.add(RUN, record(1));
    store.add(RUN, record(2));
    expect(store.sendable).toBe(2);
    expect(store.next(1)).toEqual({ run: RUN, app: APP, over: false, records: [record(1)] });
    const ended = record(0, { name: 'ai.request', ms: 4200 });
    store.add(RUN, ended);
    expect(store.waiting).toBe(3);
    expect(store.sendable).toBe(3);
    expect(store.next(10)!.records).toEqual([ended, record(1), record(2)]);
  });

  it('lets go of what was sent, and of nothing that came in its place meanwhile', () => {
    const directory = folder();
    const store = open(directory);
    store.add(RUN, record(0));
    store.add(RUN, record(1));
    const sent = store.next(10)!.records;
    const again = record(1, { ms: 5 });
    store.add(RUN, again);
    store.gone(RUN, sent);
    store.gone(NEXT, sent); // a launch it does not know
    expect(store.next(10)!.records).toEqual([again]);
    expect(lines(directory, RUN).at(-1)).toEqual({ gone: [0] });
    // The file of the launch that runs stays, also with nothing waiting.
    store.gone(RUN, [again]);
    expect(store.waiting).toBe(0);
    expect(store.next(10)).toBeNull();
    expect(existsSync(join(directory, `${RUN}.ndjson`))).toBe(true);
  });

  it('sends what a launch before left, also what began and never ended, the oldest launch first', () => {
    const directory = folder();
    const first = open(directory);
    first.add(RUN, record(0, { at: '2026-12-01T09:00:00.000Z' }));
    first.add(RUN, record(1, { name: 'sound.compile' }), true);
    first.add(RUN, record(2));
    first.gone(RUN, [first.next(1)!.records[0]!]);
    const second = open(directory);
    second.add(NEXT, record(0, { at: '2026-12-01T08:00:00.000Z' }));

    const store = open(directory);
    expect(store.waiting).toBe(3);
    expect(store.sendable).toBe(3);
    // The launch whose first waiting record is the oldest goes first.
    expect(store.next(10)).toMatchObject({ run: NEXT, over: true });
    store.gone(NEXT, store.next(10)!.records);
    expect(existsSync(join(directory, `${NEXT}.ndjson`))).toBe(false);
    const left = store.next(10)!;
    expect(left).toMatchObject({ run: RUN, over: true });
    expect(left.records).toEqual([record(1, { name: 'sound.compile' }), record(2)]);
    store.gone(RUN, left.records);
    expect(readdirSync(directory)).toEqual([]);
    expect(store.waiting).toBe(0);
  });

  it('lets what began go as it is once den-kit closes', () => {
    const store = open(folder());
    store.add(RUN, record(0, { name: 'ai.request' }), true);
    expect(store.next(10)).toBeNull();
    store.close();
    expect(store.sendable).toBe(1);
    expect(store.next(10)).toMatchObject({ over: true, records: [{ seq: 0 }] });
  });

  it('reads past what is not a record, and removes a file that is not a launch', () => {
    const directory = folder();
    mkdirSync(directory, { recursive: true });
    const head = JSON.stringify({ v: 1, run: RUN, install: INSTALL, app: APP });
    writeFileSync(
      join(directory, `${RUN}.ndjson`),
      [
        head,
        JSON.stringify({ r: record(0) }),
        JSON.stringify({ r: { ...record(1), props: { note: 'two words' } } }),
        JSON.stringify({ r: record(2), open: true }),
        JSON.stringify({ gone: [0, 'x'] }),
        '"text"',
        `{"r":{"seq":3,"name":"ed`, // den-kit was stopped in the middle of this line
      ].join('\n'),
    );
    const other = '7a1e3c9d-2b4f-4a6e-8d0c-5e9f1a2b3c4d';
    writeFileSync(join(directory, `${NEXT}.ndjson`), `{"v":2,"run":"${NEXT}"}\n`);
    writeFileSync(
      join(directory, `${other}.ndjson`),
      `${head}\n${JSON.stringify({ r: record(0) })}\n`,
    );
    writeFileSync(join(directory, `${RUN}.ndjson.tmp`), 'half a file');
    writeFileSync(join(directory, 'notes.txt'), 'not den-kit');
    const store = open(directory);
    expect(store.waiting).toBe(1);
    expect(store.next(10)).toMatchObject({ run: RUN, records: [{ seq: 2 }] });
    // A file whose first line names another launch, and one of another version, are removed.
    expect(readdirSync(directory).toSorted()).toEqual([`${RUN}.ndjson`, 'notes.txt']);
  });

  it('goes on when the data folder does not let go of a file', () => {
    const directory = folder();
    open(directory).add(RUN, record(0));
    // A folder with something in it, where a launch's file would be, is not removed.
    const stuck = (run: string) => {
      const path = join(directory, `${run}.ndjson`);
      rmSync(path, { force: true });
      mkdirSync(path);
      writeFileSync(join(path, 'inside'), '');
    };
    stuck(NEXT);
    const store = open(directory);
    expect(seqs(store)).toEqual([0]);
    // The file of the launch before becomes one too before its records are let go of.
    stuck(RUN);
    store.gone(RUN, store.next(10)!.records);
    expect(store.waiting).toBe(0);
    expect(store.next(10)).toBeNull();
    const third = '9d2c4e6f-1a3b-4c5d-8e7f-0a1b2c3d4e5f';
    store.add(third, record(0));
    store.clear();
    expect(store.waiting).toBe(0);
    expect(readdirSync(directory).toSorted()).toEqual([`${RUN}.ndjson`, `${NEXT}.ndjson`]);
  });

  it('sends a launch only with the install its records are of', () => {
    const directory = folder();
    open(directory).add(RUN, record(0));
    // The person turned usage data off and on again, which made another install ID.
    const other = '8b4d2f6a-0c1e-4d3b-a5f7-9e8d7c6b5a40';
    expect(open(directory, { install: () => other }).waiting).toBe(0);
    expect(readdirSync(directory)).toEqual([]);
    // While no install ID may send, nothing is kept.
    const off = open(directory, { install: () => null });
    off.add(RUN, record(0));
    expect(off.waiting).toBe(0);
    expect(readdirSync(directory)).toEqual([]);
  });

  it('lets nothing it cleared come back when the data folder keeps the files', () => {
    const directory = folder();
    open(directory).add(RUN, record(0));
    const store = open(directory);
    // Its files can be written to but not removed, unless den-kit runs as root.
    chmodSync(directory, 0o500);
    try {
      store.clear();
    } finally {
      chmodSync(directory, 0o700);
    }
    expect(open(directory).waiting).toBe(0);
    expect(readdirSync(directory)).toEqual([]);
  });

  it('does not send again what was sent when the data folder keeps its file', () => {
    const directory = folder();
    open(directory).add(RUN, record(0));
    const store = open(directory);
    // Its files can be written to but not removed, unless den-kit runs as root.
    chmodSync(directory, 0o500);
    try {
      store.gone(RUN, store.next(10)!.records);
    } finally {
      chmodSync(directory, 0o700);
    }
    expect(open(directory).waiting).toBe(0);
    expect(readdirSync(directory)).toEqual([]);
  });

  it('lets go of the oldest records when too many wait, and says how many', () => {
    const directory = folder();
    const before = open(directory);
    for (let seq = 0; seq < 3; seq++) before.add(RUN, record(seq));
    const dropped: number[] = [];
    const store = open(directory, { max: 4, dropped: n => dropped.push(n) });
    for (let seq = 0; seq < 3; seq++) store.add(NEXT, record(seq));
    expect(dropped).toEqual([1, 1]);
    expect(store.waiting).toBe(4);
    expect(seqs(store)).toEqual([2]);
    // With the launch before gone, the launch that runs gives way.
    store.add(NEXT, record(3));
    store.add(NEXT, record(4));
    expect(dropped).toEqual([1, 1, 1, 1]);
    expect(existsSync(join(directory, `${RUN}.ndjson`))).toBe(false);
    expect(seqs(store)).toEqual([1, 2, 3, 4]);
    // More than fit when den-kit starts: the oldest are let go of at once.
    const small: number[] = [];
    const next = open(directory, { max: 1, dropped: n => small.push(n) });
    expect(small).toEqual([3]);
    expect(seqs(next)).toEqual([4]);
  });

  it('removes every file when the records are cleared', () => {
    const directory = folder();
    open(directory).add(RUN, record(0));
    const store = open(directory);
    store.add(NEXT, record(0));
    writeFileSync(join(directory, 'notes.txt'), 'not den-kit');
    store.clear();
    expect(store.waiting).toBe(0);
    expect(store.next(10)).toBeNull();
    expect(readdirSync(directory)).toEqual(['notes.txt']);
    open(folder()).clear(); // no folder yet
  });

  it('writes a long file again without the records that no longer wait', () => {
    const directory = folder();
    const store = open(directory);
    for (let seq = 0; seq < 2100; seq++) store.add(RUN, record(seq));
    store.add(RUN, record(2100, { name: 'ai.request' }), true);
    const sent = store.next(5000)!.records;
    expect(sent).toHaveLength(2100);
    store.gone(RUN, sent.slice(0, 2099));
    expect(lines(directory, RUN)).toEqual([
      { v: 1, run: RUN, install: INSTALL, app: APP },
      { r: record(2099) },
      { r: record(2100, { name: 'ai.request' }), open: true },
    ]);
    // What comes after goes on in the same file.
    store.add(RUN, record(2101));
    expect(open(directory).waiting).toBe(3);
  });

  it('keeps the records while den-kit runs when the data folder refuses them', () => {
    const base = mkdtempSync(join(tmpdir(), 'den-kit-usage-'));
    writeFileSync(join(base, 'usage'), 'a file where the folder should be');
    const store = open(join(base, 'usage'));
    store.add(RUN, record(0));
    store.add(RUN, record(1));
    expect(seqs(store)).toEqual([0, 1]);
    store.gone(RUN, store.next(1)!.records);
    expect(seqs(store)).toEqual([1]);
  });
});
