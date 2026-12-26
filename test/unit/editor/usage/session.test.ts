// The records the session makes where things happen (src/editor/session.ts): a compile that
// ends, a work file that is written or opened, and the start of another work, which is another
// work to the records too.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { KitSession } from '../../../../src/editor/session.ts';
import { Usage } from '../../../../src/editor/usage/recorder.ts';
import type { UsageRun } from '../../../../src/host/consent.ts';
import type { UsageRecord } from '../../../../src/host/usage.ts';
import type { Artifact } from '../../../../src/sound/compile/protocol.ts';
import { id, ids } from '../../consent/fakes.ts';

interface FakeWorker {
  posted: Array<{ id: number; hash: string }>;
  postMessage(message: { id: number; hash: string }): void;
  terminate(): void;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: null;
  onmessageerror: null;
}

const run: UsageRun = {
  id: id(800),
  install: id(900),
  began: null,
  off: [],
  lost: { dropped: 0, invalid: 0, off: 0 },
};

function setup() {
  const workers: FakeWorker[] = [];
  const session = new KitSession({
    storage: null,
    createWorker: () => {
      const worker: FakeWorker = {
        posted: [],
        postMessage(message) {
          worker.posted.push(message);
        },
        terminate() {},
        onmessage: null,
        onerror: null,
        onmessageerror: null,
      };
      workers.push(worker);
      return worker as never;
    },
    engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
  });
  const made: UsageRecord[] = [];
  const usage = new Usage({ record: (_run, record) => void made.push(record) }, null, {
    uuid: ids(),
  });
  session.usage = usage;
  usage.begin(run);
  return {
    session,
    usage,
    made,
    workers,
    named: (...names: string[]) => made.filter(record => names.includes(record.name)),
  };
}

const artifact = (hash: string, bytes: number) =>
  ({
    hash,
    meta: {},
    moduleSource: '',
    wasm: new ArrayBuffer(bytes),
    processorName: '',
    sampleRate: 48000,
    compileMs: 1,
  }) as unknown as Artifact;

/** A work file is written with a playable build: the sound compiles, and den-kit's player is there. */
function playable(session: KitSession) {
  session.compileApart = async () => artifact('h', 1);
  vi.stubGlobal('location', { href: 'http://den-kit.test/' });
  vi.stubGlobal('fetch', async (url: URL | string) => {
    const path = new URL(String(url), 'http://den-kit.test/').pathname;
    if (path === '/player/manifest.json')
      return new Response(JSON.stringify({ 'player.html': { file: 'player.html' } }));
    if (path === '/player/player.html') return new Response('<!doctype html>');
    return new Response(null, { status: 404 });
  });
}
/** A work file is written without a playable build: the sound does not compile. */
function unplayable(session: KitSession) {
  session.compileApart = async () => {
    throw new Error('The sound does not compile.');
  };
}

afterEach(() => vi.unstubAllGlobals());

describe('a compile', () => {
  it('is recorded when it ends, with the size of the sound, and not for a sound compiled before', async () => {
    const { session, workers, named } = setup();
    session.loadStarter('bass');
    const compiling = session.compileNow();
    expect(named('sound.compile')).toEqual([]);
    const job = workers[0]!.posted[0]!;
    workers[0]!.onmessage!({ data: { id: job.id, result: artifact(job.hash, 12_345) } });
    await compiling;
    const [record] = named('sound.compile');
    expect(record!.props).toEqual({
      result: 'ok',
      modules: Object.keys(session.doc.value.nodes).length,
      bytes: 12_000,
      effect: false,
      first: true,
      errors: 0,
      warnings: expect.any(Number),
    });
    expect(record!.ms).toBeGreaterThanOrEqual(0);

    await session.compileNow();
    expect(named('sound.compile')).toHaveLength(1);
  });
});

describe('a work file', () => {
  it('is recorded when it is written, with what the work holds as part of it', async () => {
    const { session, named } = setup();
    session.loadStarter('bass');
    playable(session);
    const bytes = await session.exportWork();
    const [written] = named('work.export');
    expect(written!.props).toMatchObject({
      ok: true,
      modules: Object.keys(session.doc.value.nodes).length,
      playable: true,
      missing: 0,
    });
    expect(written!.props!.bytes).toBeGreaterThan(0);
    expect(written!.props!.bytes).toBeLessThanOrEqual(bytes.length * 1.05);
    const [state] = named('work.state');
    expect(state!.parent).toBe(written!.seq);
    expect(named('work.module').every(each => each.parent === state!.seq)).toBe(true);
  });

  it.each(['saved', 'failed', 'canceled'] as const)(
    'waits for the save result before recording an export (%s)',
    async result => {
      const { session, named } = setup();
      session.loadStarter('bass');
      playable(session);
      const save = vi.fn(async (bytes: Uint8Array) => {
        expect(bytes.length).toBeGreaterThan(0);
        expect(named('work.export')).toEqual([]);
        return result;
      });
      await session.exportWork(save);
      expect(save).toHaveBeenCalledOnce();
      expect(named('work.export')).toHaveLength(1);
      expect(named('work.export')[0]!.props!.ok).toBe(result === 'saved');
    },
  );

  it('is recorded without a playable build when the sound does not compile', async () => {
    const { session, named } = setup();
    session.loadStarter('bass');
    unplayable(session);
    await session.exportWork();
    expect(named('work.export')[0]!.props).toMatchObject({ ok: true, playable: false });
  });

  it('is recorded when it is opened, as the start of another work', async () => {
    const { session, named, made } = setup();
    session.loadStarter('bass');
    const before = made.at(-1)?.work ?? null;
    unplayable(session);
    const bytes = await session.exportWork();
    expect(await session.importWork(bytes)).toBe(true);
    const [opened] = named('work.import');
    expect(opened!.props).toMatchObject({
      ok: true,
      modules: Object.keys(session.doc.value.nodes).length,
      repairs: 0,
    });
    const started = named('work.start').at(-1)!;
    expect(started.props).toEqual({ how: 'import' });
    expect(started.parent).toBe(opened!.seq);
    // The work that was opened is another one: its records carry another ID.
    expect(opened!.work).toBe(started.work);
    expect(opened!.work).not.toBe(before);
  });

  it('is recorded when it is refused, with why', async () => {
    const { session, named } = setup();
    expect(await session.importWork(new TextEncoder().encode('not a work file'))).toBe(false);
    expect(session.importText('{"not":"a work"}')).toBe(false);
    const refused = named('work.import');
    expect(refused).toHaveLength(2);
    for (const record of refused) {
      expect(record.props!.ok).toBe(false);
      expect(typeof record.props!.reason).toBe('string');
    }
    expect(named('work.start')).toEqual([]);
  });
});

describe('another work', () => {
  it('has another ID in the records, and the one before comes back with an undo', () => {
    const { session, usage, made } = setup();
    usage.event('view.show', { view: 'sound' });
    session.loadStarter('bass');
    usage.workStarted({ how: 'starter', name: 'bass' });
    session.undo();
    usage.event('view.show', { view: 'ui' });
    const works = made.map(record => record.work);
    expect(works[0]).toBe(works.at(-1));
    expect(made.find(record => record.name === 'work.start')!.work).not.toBe(works[0]);
  });
});
