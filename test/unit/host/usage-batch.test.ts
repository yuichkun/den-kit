// The format of a batch of usage records (src/host/usage-batch.ts): what a batch and a record
// must hold, and that nothing else passes, so that no text a person wrote fits in one.
import { describe, expect, it } from 'vite-plus/test';
import {
  MAX_BATCH_RECORDS,
  MAX_RECORD_PROPS,
  appProblem,
  batchProblem,
  recordProblem,
  type UsageBatch,
  type UsageRecord,
} from '../../../src/host/usage-batch.ts';

const INSTALL = '3f2c8f8e-5b7a-4c1e-9d2a-6b0e4f1a7c55';
const RUN = '0b7d8a52-33f4-4e0b-9c44-1f1f6f0f2a10';
const WORK = '7a1e3c9d-2b4f-4a6e-8d0c-5e9f1a2b3c4d';
const record = (more: Partial<UsageRecord> = {}): UsageRecord => ({
  seq: 0,
  name: 'ai.request',
  at: '2026-12-01T10:00:00.250Z',
  props: {},
  ...more,
});
const batch = (more: Record<string, unknown> = {}): UsageBatch =>
  ({
    v: 1,
    install: INSTALL,
    run: RUN,
    sent_at: '2026-12-01T10:01:00Z',
    app: { version: '0.3.0', os: 'macOS 26.2', arch: 'arm64', host: 'desktop' },
    records: [record()],
    ...more,
  }) as UsageBatch;

describe('a usage record', () => {
  it('holds what happened, when, and numbers, true or false, or one word each', () => {
    expect(recordProblem(record())).toBeNull();
    expect(
      recordProblem(
        record({
          seq: 12,
          ms: 4200,
          work: WORK,
          parent: 3,
          props: {
            status: 'applied',
            tools: 4,
            sketch: false,
            module: 'den.filter',
            kind: 'a-b:c',
          },
        }),
      ),
    ).toBeNull();
  });

  it('has no place for text', () => {
    for (const held of ['two words', 'a/b', 'café', '', 'x'.repeat(49), 'line\nbreak', '"quoted"'])
      expect(recordProblem(record({ props: { note: held } }))).toMatch(/note is not/);
    for (const held of [null, ['a'], { a: 1 }, Number.NaN, Number.POSITIVE_INFINITY])
      expect(recordProblem(record({ props: { note: held as never } }))).toMatch(/note is not/);
    expect(recordProblem(record({ name: 'made a bass' }))).toBe('name is not a name');
    expect(recordProblem(record({ name: 'Ai.Request' }))).toBe('name is not a name');
    expect(recordProblem(record({ props: { 'my note': 1 } }))).toMatch(/key that is not a name/);
    expect(recordProblem({ ...record(), text: 'hello' })).toBe('a record has "text"');
  });

  it('is refused when a field is not what it should be', () => {
    expect(recordProblem(null)).toBe('a record is not an object');
    expect(recordProblem([record()])).toBe('a record is not an object');
    expect(recordProblem(record({ seq: -1 }))).toMatch(/seq/);
    expect(recordProblem(record({ seq: 1.5 }))).toMatch(/seq/);
    expect(recordProblem(record({ at: '2026-12-01 10:00:00' }))).toBe('at is not a time');
    expect(recordProblem(record({ at: '2026-13-41T10:00:00Z' }))).toBe('at is not a time');
    expect(recordProblem(record({ at: '2026-12-01T10:00:00+09:00' }))).toBe('at is not a time');
    expect(recordProblem(record({ ms: -5 }))).toMatch(/ms/);
    expect(recordProblem(record({ ms: 0.5 }))).toMatch(/ms/);
    expect(recordProblem(record({ parent: -1 }))).toMatch(/parent/);
    expect(recordProblem(record({ work: 'my-song' }))).toBe('work is not an ID');
    expect(recordProblem(record({ work: WORK.toUpperCase() }))).toBe('work is not an ID');
    expect(recordProblem({ ...record(), props: undefined })).toBe('props is not an object');
    const many = Object.fromEntries(
      Array.from({ length: MAX_RECORD_PROPS + 1 }, (_, i) => [`k${i}`, i]),
    );
    expect(recordProblem(record({ props: many }))).toBe('props has too many values');
  });
});

describe('a batch of usage records', () => {
  it('is the records of one launch, with the install, the launch and the den-kit it ran in', () => {
    expect(batchProblem(batch())).toBeNull();
    expect(
      batchProblem(
        batch({ records: Array.from({ length: MAX_BATCH_RECORDS }, (_, seq) => record({ seq })) }),
      ),
    ).toBeNull();
  });

  it('is refused when anything else is in it, or a field is not what it should be', () => {
    expect(batchProblem('{}')).toBe('the batch is not an object');
    expect(batchProblem(batch({ email: 'me@example.com' }))).toBe('the batch has "email"');
    expect(batchProblem(batch({ v: 2 }))).toMatch(/version/);
    expect(batchProblem(batch({ install: 'me' }))).toBe('install is not an ID');
    expect(batchProblem(batch({ run: undefined }))).toBe('run is not an ID');
    expect(batchProblem(batch({ sent_at: 'now' }))).toBe('sent_at is not a time');
    expect(batchProblem(batch({ records: [] }))).toMatch(/1 to 200/);
    expect(
      batchProblem(
        batch({
          records: Array.from({ length: MAX_BATCH_RECORDS + 1 }, (_, seq) => record({ seq })),
        }),
      ),
    ).toMatch(/1 to 200/);
    expect(batchProblem(batch({ records: {} }))).toBe('records is not a list');
    expect(batchProblem(batch({ records: [record(), record({ name: 'Bad Name' })] }))).toBe(
      'name is not a name',
    );
  });

  it('says which den-kit a launch ran in with short values only', () => {
    const app = {
      version: '0.3.0-beta.1+5',
      os: 'Windows 10.0.26100',
      arch: 'x64',
      host: 'desktop',
    };
    expect(appProblem(app)).toBeNull();
    expect(appProblem({ ...app, os: 'Linux 6.8.0-45-generic' })).toBeNull();
    expect(appProblem({ ...app, user: 'me' })).toBe('app has "user"');
    expect(appProblem({ ...app, os: 'macOS 26.2 (my own computer, at home)' })).toMatch(/app\.os/);
    expect(appProblem({ ...app, version: 'x'.repeat(33) })).toMatch(/app\.version/);
    expect(appProblem({ ...app, arch: 'arm 64' })).toMatch(/app\.arch/);
    expect(appProblem({ ...app, host: 'Desktop' })).toMatch(/app\.host/);
    expect(appProblem({ version: '1', os: 'macOS', arch: 'arm64' })).toMatch(/app\.host/);
    expect(batchProblem(batch({ app: null }))).toBe('app is not an object');
  });
});
