// Making usage records (src/editor/usage/recorder.ts): nothing before a run begins or after it
// ends; each record with its number, its time and the random ID of the open work, which is the
// same on the next launch and another for each work and each install; what takes time recorded
// when it ends; and a run for each install ID the host gives.
import { describe, expect, it } from 'vite-plus/test';
import type { ConsentState, UsageRun } from '../../../../src/host/consent.ts';
import type { UsageRecord } from '../../../../src/host/usage.ts';
import { USAGE_WORK_KEY, Usage, followConsent } from '../../../../src/editor/usage/recorder.ts';
import type { StorageLike } from '../../../../src/editor/session.ts';
import { id, ids } from '../../consent/fakes.ts';

const INSTALL = id(900);

function run(more: Partial<UsageRun> = {}): UsageRun {
  return {
    id: id(800),
    install: INSTALL,
    began: null,
    off: [],
    lost: { dropped: 0, invalid: 0, off: 0 },
    ...more,
  };
}

/** The editor's records, in memory. */
function records(initial: Record<string, string> = {}) {
  const items = new Map(Object.entries(initial));
  const storage: StorageLike = {
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => void items.set(key, value),
    removeItem: key => void items.delete(key),
  };
  return { items, storage };
}

function setup(kept = records(), uuid = ids()) {
  const made: Array<UsageRecord & { run: string }> = [];
  let now = 1_000_000;
  let clock = 0;
  const record = (of: string, each: UsageRecord) => void made.push({ run: of, ...each });
  const usage = new Usage({ record }, kept.storage, {
    now: () => now,
    clock: () => clock,
    uuid,
  });
  return {
    usage,
    made,
    kept,
    /** Moves the time on, by the wall clock and the one that only goes forward. */
    pass(ms: number) {
      now += ms;
      clock += ms;
    },
  };
}

describe('a run', () => {
  it('records nothing before it begins and after it ends', () => {
    const { usage, made } = setup();
    expect(usage.event('app.stop', { open_ms: 1 })).toBeNull();
    expect(usage.start('ai.request').seq).toBeNull();
    expect(usage.reserve()).toBeNull();
    usage.begin(run());
    expect(usage.event('view.show', { view: 'sound' })).toBe(0);
    usage.end();
    expect(usage.on.value).toBe(false);
    expect(usage.event('view.show', { view: 'ui' })).toBeNull();
    expect(made).toHaveLength(1);
  });

  it('numbers its records from 0, with the time and the work', () => {
    const { usage, made, pass } = setup();
    usage.begin(run());
    usage.event('view.show', { view: 'sound', edit: false });
    pass(250);
    usage.event('app.stop', { open_ms: 250.4 }, { parent: 0 });
    expect(made).toEqual([
      {
        run: id(800),
        seq: 0,
        at: 1_000_000,
        name: 'view.show',
        work: id(1),
        props: { view: 'sound', edit: false },
      },
      {
        run: id(800),
        seq: 1,
        at: 1_000_250,
        name: 'app.stop',
        work: id(1),
        parent: 0,
        props: { open_ms: 250 },
      },
    ]);
  });

  it('says in its first records how the install began and what was lost before', () => {
    const { usage, made } = setup();
    usage.begin(run({ began: 'settings', lost: { dropped: 3, invalid: 0, off: 1 } }));
    expect(made.map(record => [record.name, record.props])).toEqual([
      ['consent.set', { where: 'settings', version: 1 }],
      ['usage.lost', { dropped: 3, invalid: 0, off: 1 }],
    ]);
    expect(usage.began).toBe('settings');
  });

  it('does not make a record the receiver has stopped, and gives it no number', () => {
    const { usage, made } = setup();
    usage.begin(run({ off: ['view.show', 'ai.tool'] }));
    expect(usage.event('view.show', { view: 'sound' })).toBeNull();
    expect(usage.start('ai.tool', { tool: 'kit_look' }).seq).toBeNull();
    expect(usage.event('app.stop', { open_ms: 1 })).toBe(0);
    expect(made).toHaveLength(1);
  });

  it('lets go of a record with a value it may not hold, and counts it', () => {
    const { usage, made } = setup();
    usage.begin(run());
    expect(usage.make('sound.compile', { issue: 'The node "lead" is unknown.' })).toBeNull();
    expect(usage.refused).toBe(1);
    expect(made).toHaveLength(0);
  });

  it('goes on when the host cannot take a record', () => {
    const usage = new Usage(
      {
        record() {
          throw new Error('The queue is gone.');
        },
      },
      null,
    );
    usage.begin(run());
    expect(usage.event('app.stop', { open_ms: 1 })).toBe(0);
  });
});

describe('what takes time', () => {
  it('is one record, made when it ends, as begun when it began', () => {
    const { usage, made, pass } = setup();
    usage.begin(run());
    const request = usage.start('ai.request', { attachments: 1 });
    expect(request.seq).toBe(0);
    pass(100);
    const tool = usage.start('ai.tool', { tool: 'kit_look' }, { parent: request.seq });
    pass(40);
    tool.end({ ok: true });
    pass(60);
    request.end({ result: 'applied' });
    request.end({ result: 'failed' });
    expect(
      made.map(({ seq, at, ms, name, parent, props }) => [seq, at, ms, name, parent, props]),
    ).toEqual([
      [1, 1_000_100, 40, 'ai.tool', 0, { tool: 'kit_look', ok: true }],
      [0, 1_000_000, 200, 'ai.request', undefined, { attachments: 1, result: 'applied' }],
    ]);
  });

  it('is recorded as it stands when den-kit closes first, before the last record', () => {
    const { usage, made, pass } = setup();
    usage.begin(run());
    usage.start('ai.request', { attachments: 0 });
    let flushed = 0;
    usage.onFlush(() => flushed++);
    pass(500);
    usage.stop();
    expect(flushed).toBe(1);
    expect(made.map(({ name, ms, props }) => [name, ms, props])).toEqual([
      ['ai.request', 500, { attachments: 0 }],
      ['app.stop', undefined, { open_ms: 500 }],
    ]);
    // Nothing more is recorded, also when the host gives another run.
    usage.begin(run());
    expect(usage.event('view.show', { view: 'sound' })).toBeNull();
  });

  it('takes a time measured from when it began', () => {
    const { usage, made, pass } = setup();
    usage.begin(run());
    const took = usage.timed();
    pass(75);
    usage.event('work.export', { ok: true }, took());
    expect(made[0]).toMatchObject({ at: 1_000_000, ms: 75 });
  });

  it('is not recorded into the run after its own', () => {
    const { usage, made } = setup();
    usage.begin(run());
    const request = usage.start('ai.request');
    usage.begin(run({ id: id(801) }));
    request.end({ result: 'applied' });
    expect(made).toHaveLength(0);
  });
});

describe('the ID of a work', () => {
  it('is the same on the next launch of the same install, and another for another install', () => {
    const first = setup();
    first.usage.begin(run());
    first.usage.event('view.show', { view: 'sound' });
    expect(first.kept.items.get(USAGE_WORK_KEY)).toBe(`${INSTALL} ${id(1)}`);

    const later = () => `00000000-0000-4000-8000-0000000000ff`;
    const again = setup(records(Object.fromEntries(first.kept.items)), later);
    again.usage.begin(run({ id: id(801) }));
    again.usage.event('view.show', { view: 'sound' });
    expect(again.made[0]!.work).toBe(id(1));

    const other = setup(records(Object.fromEntries(first.kept.items)), later);
    other.usage.begin(run({ id: id(802), install: id(901) }));
    other.usage.event('view.show', { view: 'sound' });
    expect(other.made[0]!.work).toBe(later());
  });

  it('is forgotten when the run ends without den-kit closing', () => {
    const { usage, kept } = setup();
    usage.begin(run());
    usage.end();
    expect(kept.items.has(USAGE_WORK_KEY)).toBe(false);
  });

  it('is forgotten when there is no install, also when no run began since den-kit opened', () => {
    const kept = records({ [USAGE_WORK_KEY]: `${INSTALL} ${id(1)}` });
    const { usage } = setup(kept);
    usage.forget();
    expect(kept.items.has(USAGE_WORK_KEY)).toBe(false);

    const running = setup();
    running.usage.begin(run());
    running.usage.forget();
    expect(running.usage.on.value).toBe(false);
    expect(running.kept.items.has(USAGE_WORK_KEY)).toBe(false);
  });

  it('is another for each work the person starts, and comes back with an undo of the start', () => {
    const { usage, made } = setup();
    usage.begin(run());
    const works = () => made.map(record => record.work);
    usage.event('view.show', { view: 'sound' });
    let flushed = 0;
    usage.onFlush(() => flushed++);
    usage.workReplaced('tx1');
    expect(flushed).toBe(1);
    const started = usage.workStarted({ how: 'empty' });
    usage.workRestored('undo', 'tx1');
    usage.event('view.show', { view: 'ui' });
    usage.workRestored('redo', 'tx1');
    usage.event('view.show', { view: 'code' });
    expect(works()).toEqual([id(1), id(2), id(1), id(2)]);
    // An undo of the start names the record of how the work was started.
    expect(usage.recordOfStep('tx1')).toBe(started);
  });
});

describe('what a minute adds up', () => {
  it('starts from nothing each time it is taken, and adds nothing while no run is on', () => {
    const { usage } = setup();
    usage.tally('inputs');
    usage.begin(run());
    usage.tally('inputs');
    usage.tally('sound_ms', 250);
    expect(usage.takeTallies()).toMatchObject({ inputs: 1, sound_ms: 250, notes_midi: 0 });
    expect(usage.takeTallies()).toMatchObject({ inputs: 0, sound_ms: 0 });
  });
});

describe('following the host', () => {
  function host(initial: string | null) {
    let install = initial;
    let runs = 0;
    const listeners = new Set<() => void>();
    return {
      consent: {
        async state(): Promise<ConsentState> {
          return {
            is: 'answered',
            of: 'device',
            usage: install ? { install } : null,
            crashes: false,
            untold: [],
          };
        },
        async run() {
          return install ? run({ id: id(800 + ++runs), install }) : null;
        },
        onChange(listener: () => void) {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
      async give(next: string | null) {
        install = next;
        for (const listener of listeners) listener();
        await settle();
      },
    };
  }
  const settle = async () => {
    for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  };

  it('begins a run for the install the host gives, and ends it when there is none', async () => {
    const { usage, made } = setup();
    const { consent, give } = host(null);
    followConsent(usage, consent);
    await settle();
    expect(usage.on.value).toBe(false);

    await give(INSTALL);
    expect(usage.on.value).toBe(true);
    usage.event('view.show', { view: 'sound' });
    await give(null);
    expect(usage.on.value).toBe(false);

    // Another install is another run, with records numbered from 0 and another ID for the work.
    await give(id(901));
    usage.event('view.show', { view: 'sound' });
    expect(made.map(({ run: of, seq }) => [of, seq])).toEqual([
      [id(801), 0],
      [id(802), 0],
    ]);
    expect(made[0]!.work).not.toBe(made[1]!.work);
  });

  it('keeps the ID of the open work from one launch to the next of the same install', async () => {
    const kept = records({ [USAGE_WORK_KEY]: `${INSTALL} ${id(77)}` });
    const { usage, made } = setup(kept);
    const { consent } = host(INSTALL);
    followConsent(usage, consent);
    await settle();
    usage.event('view.show', { view: 'sound' });
    expect(made[0]!.work).toBe(id(77));
  });

  it('forgets what an earlier launch kept of an install when the host gives none as den-kit opens', async () => {
    const kept = records({ [USAGE_WORK_KEY]: `${INSTALL} ${id(1)}` });
    const { usage } = setup(kept);
    const { consent, give } = host(null);
    followConsent(usage, consent);
    await settle();
    expect(kept.items.has(USAGE_WORK_KEY)).toBe(false);
    // A run that begins later is of another install, and its work has another ID.
    await give(id(901));
    usage.event('view.show', { view: 'sound' });
    expect(kept.items.get(USAGE_WORK_KEY)).not.toBe(`${INSTALL} ${id(1)}`);
  });

  it('stops following', async () => {
    const { usage } = setup();
    const { consent, give } = host(null);
    const stop = followConsent(usage, consent);
    await settle();
    stop();
    await give(INSTALL);
    expect(usage.on.value).toBe(false);
  });
});
