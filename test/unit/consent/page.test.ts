// The Consent of a host whose page keeps the answer: what den-kit is told, what reaches the
// account service and when, and what happens to the records as the answer, the account and
// the receiver change.
import { describe, expect, it } from 'vite-plus/test';
import { CONSENT_VERSION } from '../../../src/host/consent.ts';
import { absent, isAbsent } from '../../../src/host/part.ts';
import type { Account, Consent } from '../../../src/host/index.ts';
import { CONSENT_KEY } from '../../../consent/answers.ts';
import { WAIT, pageConsent, type ConsentParts } from '../../../consent/page.ts';
import { QUEUE_LIMITS, QUEUE_PREFIX } from '../../../consent/queue.ts';
import { SEND } from '../../../consent/sender.ts';
import { clock, id, memory, record, service, settle } from './fakes.ts';

const yes = { usage: true, crashes: true };
const answer = (usage: boolean, crashes: boolean) => ({ usage, crashes, version: CONSENT_VERSION });

/** A device: its storage and its account service stay while den-kit is opened again (`open`). */
function device(initial: Record<string, string> = {}) {
  const store = memory(initial);
  const time = clock();
  const api = service();
  let made = 0;
  const uuid = () => `00000000-0000-4000-8000-${String(++made).padStart(12, '0')}`;
  const open = (parts: Partial<ConsentParts> = {}) => {
    const crashes: boolean[] = [];
    const page = new EventTarget();
    const opened = pageConsent({
      storage: store.storage,
      account: api.account,
      receiver: 'Example Inc.',
      contact: 'data@example.test',
      policy: 'https://example.test/privacy',
      list: 'https://example.test/usage-data',
      scope: 'install',
      crashes: on => crashes.push(on),
      header: () => ({ version: '1.2.3', host: 'web', lang: 'en-GB' }),
      now: time.now,
      uuid,
      later: time.later,
      ...parts,
    });
    const changes = { count: 0 };
    const consent = opened.consent as Consent;
    if (!isAbsent(opened.consent)) consent.onChange(() => changes.count++);
    return { ...opened, consent, account: opened.account as Account, crashes, changes, page };
  };
  const kept = () => JSON.parse(store.records.get(CONSENT_KEY) ?? 'null');
  const waiting = () => [...store.records.keys()].filter(key => key.startsWith(QUEUE_PREFIX));
  return { ...store, time, api, open, kept, waiting };
}

/** Holds consent writes until the test lets the host finish saving them. */
function pauseWrites(storage: ReturnType<typeof memory>['storage']) {
  let resume!: () => void;
  const paused = new Promise<void>(resolve => (resume = resolve));
  const write = storage.write;
  storage.write = async (key, value) => {
    if (key === CONSENT_KEY) await paused;
    await write(key, value);
  };
  return resume;
}

describe('what a host offers', () => {
  it('has no Consent when the release names no receiver, no contact or no privacy policy, and leaves the account as it is', () => {
    const { open, api } = device();
    for (const parts of [{ receiver: null }, { contact: null }, { policy: null }]) {
      const opened = open(parts);
      expect(isAbsent(opened.consent)).toBe(true);
      expect(opened.account).toBe(api.account);
    }
  });

  it('has no Consent when it can send nothing', () => {
    const { open } = device();
    expect(isAbsent(open({ account: absent(), crashes: null }).consent)).toBe(true);
  });

  it('sends usage data only with an account service, and crash reports only where the host has them', async () => {
    const { open } = device();
    const noAccount = open({ account: absent() });
    expect(noAccount.consent.kinds).toEqual(['crashes']);
    await noAccount.consent.set(yes);
    expect(await noAccount.consent.state()).toMatchObject({ usage: null, crashes: true });
    expect(await noAccount.consent.run()).toBeNull();

    const noCrashes = device().open({ crashes: null });
    expect(noCrashes.consent.kinds).toEqual(['usage']);
    await noCrashes.consent.set(yes);
    expect(await noCrashes.consent.state()).toMatchObject({
      usage: { install: id(1) },
      crashes: false,
    });
  });

  it('names the receiver, the contact and the privacy policy the release gives, and the list of what is sent', () => {
    const { consent } = device().open();
    expect(consent).toMatchObject({
      receiver: 'Example Inc.',
      contact: 'data@example.test',
      policy: 'https://example.test/privacy',
      list: 'https://example.test/usage-data',
      scope: 'install',
    });
  });
});

describe('before the person answers', () => {
  it('asks, and sends nothing', async () => {
    const { open, api, records, time } = device();
    const { consent, crashes } = open();
    expect(await consent.state()).toEqual({ is: 'asking' });
    expect(await consent.run()).toBeNull();
    consent.record(id(9), record(0));
    await time.advance(10 * SEND.afterMs);
    expect(api.sent).toEqual([]);
    expect(records.size).toBe(0);
    expect(crashes).toEqual([false]);
  });

  it('touches neither the storage nor the account service in a page den-kit does not start in', async () => {
    const { open, api, records, time } = device({
      [CONSENT_KEY]: JSON.stringify({ device: answer(true, true), account: { is: 'unknown' } }),
    });
    const before = records.get(CONSENT_KEY);
    open();
    await time.advance(10 * SEND.afterMs);
    expect(api.sent).toEqual([]);
    expect(records.get(CONSENT_KEY)).toBe(before);
  });

  it('sends nothing when the storage cannot keep the answer, and asks again', async () => {
    const { open, api, time, failing } = device();
    const { consent, crashes, changes } = open();
    await consent.state();
    failing.add('write');
    await expect(consent.set(yes)).rejects.toThrow();
    expect(await consent.state()).toEqual({ is: 'asking' });
    expect(await consent.run()).toBeNull();
    expect(crashes).toEqual([false]);
    expect(changes.count).toBe(0);
    await time.advance(10 * SEND.afterMs);
    expect(api.sent).toEqual([]);
    // The answer is in force once the storage takes it.
    failing.delete('write');
    await consent.set(yes);
    expect(await consent.state()).toMatchObject({ is: 'answered', of: 'device', crashes: true });
    expect(await consent.run()).not.toBeNull();
    expect(crashes).toEqual([false, true]);
    // The storage of another launch has the answer too.
    expect(await open().consent.state()).toMatchObject({ is: 'answered', of: 'device' });
  });

  it('says so when the kept answer cannot be read, and sends nothing', async () => {
    const { open, failing, api } = device();
    failing.add('read');
    const { consent } = open();
    await expect(consent.state()).rejects.toThrow();
    await expect(consent.set(yes)).rejects.toThrow();
    await expect(consent.run()).rejects.toThrow();
    expect(api.sent).toEqual([]);
  });
});

describe('usage data on a device where nobody is signed in', () => {
  it('starts with the yes: a run under a new install ID, whose records are sent with what the run says', async () => {
    const { open, api, time, kept } = device();
    const { consent, changes } = open();
    await consent.state();
    await consent.set(yes);
    expect(changes.count).toBe(1);
    expect(await consent.state()).toEqual({
      is: 'answered',
      of: 'device',
      usage: { install: id(1) },
      crashes: true,
      untold: [],
    });
    const run = await consent.run();
    expect(run).toEqual({
      id: id(2),
      install: id(1),
      began: 'first',
      off: [],
      lost: { dropped: 0, invalid: 0, off: 0 },
    });
    consent.record(run!.id, record(0));
    // Not a record, and a record of no run: both are let go.
    consent.record(run!.id, { ...record(1), name: 'Not A Name' });
    consent.record(id(77), record(1));
    await time.advance(SEND.afterMs);
    expect(api.batches().map(batch => batch.body)).toEqual([
      {
        v: 1,
        install: id(1),
        run: id(2),
        sent_at: time.now(),
        app: {
          version: '1.2.3',
          host: 'web',
          lang: 'en-GB',
          first_month: '2026-12',
          run_n: 1,
          consent: CONSENT_VERSION,
        },
        records: [record(0)],
      },
    ]);
    // Nobody is signed in: the account service is asked nothing else.
    expect(api.sent).toHaveLength(1);
    expect(kept().install).toMatchObject({ began: null, runs: 1 });
  });

  it('gives a run that has no record yet again, and a new one after its first record', async () => {
    const { consent } = device().open();
    await consent.set(yes);
    const first = await consent.run();
    expect(await consent.run()).toBe(first);
    consent.record(first!.id, record(0));
    const second = await consent.run();
    expect(second).toMatchObject({ install: id(1), began: null });
    expect(second!.id).not.toBe(first!.id);
    // The run before is over: its records are let go.
    consent.record(first!.id, record(1));
    consent.record(second!.id, record(0));
  });

  it('remembers the answer the next time den-kit opens, and counts the runs of the install', async () => {
    const { open, api, time } = device();
    const first = open();
    await first.consent.set(yes);
    const one = await first.consent.run();
    first.consent.record(one!.id, record(0));
    await first.flush(1000);

    const second = open();
    expect(await second.consent.state()).toMatchObject({ usage: { install: id(1) } });
    expect(second.crashes).toEqual([true]);
    const two = await second.consent.run();
    expect(two).toMatchObject({ install: id(1), began: null });
    second.consent.record(two!.id, record(0));
    await time.advance(SEND.afterMs);
    expect(api.batches().map(batch => batch.body.app.run_n)).toEqual([1, 2]);
  });

  it('stops with the no: what waits is let go, and the receiver is asked to delete what the device sent', async () => {
    const { open, api, time, waiting, kept } = device();
    const { consent, changes } = open();
    await consent.set(yes);
    const run = await consent.run();
    consent.record(run!.id, record(0));
    await time.advance(3000);
    expect(waiting()).toHaveLength(1);
    await consent.set({ usage: false, crashes: true });
    await settle();
    expect(changes.count).toBe(2);
    expect(await consent.state()).toMatchObject({ usage: null, crashes: true });
    expect(waiting()).toEqual([]);
    expect(api.sent.map(sent => [sent.path, sent.body])).toEqual([
      ['/v1/usage/forget', { install: id(1) }],
    ]);
    expect(kept()).toMatchObject({ install: null, used: [], forgetting: [] });
    // The run is over.
    consent.record(run!.id, record(1));
    await time.advance(10 * SEND.afterMs);
    expect(api.sent).toHaveLength(1);
    expect(await consent.run()).toBeNull();
    // A new yes starts under a new ID.
    await consent.set(yes);
    const again = await consent.run();
    expect(again).toMatchObject({ began: 'settings' });
    expect(again!.install).not.toBe(id(1));
  });

  it('goes on as before when the storage cannot keep a change of the answer', async () => {
    const { open, api, time, failing } = device();
    const { consent, crashes, changes } = open();
    await consent.set(yes);
    const run = await consent.run();
    failing.add('write');
    await expect(consent.set({ usage: false, crashes: false })).rejects.toThrow();
    expect(await consent.state()).toMatchObject({
      usage: { install: run!.install },
      crashes: true,
    });
    expect(crashes).toEqual([false, true]);
    expect(changes.count).toBe(1);
    // The run goes on, and nothing is asked to be deleted.
    consent.record(run!.id, record(0));
    await time.advance(SEND.afterMs);
    expect(api.batches().map(batch => batch.body.records)).toEqual([[record(0)]]);
    expect(api.state.forgotten).toEqual([]);
  });

  it('asks again for a deletion that failed, later and the next time den-kit opens', async () => {
    const { open, api, time, kept } = device();
    const first = open();
    await first.consent.set(yes);
    api.state.answer = request => (request.path === '/v1/usage/forget' ? api.json(503, {}) : null);
    await first.consent.set({ usage: false, crashes: false });
    await settle();
    await time.advance(WAIT.retryMs);
    expect(api.to('/v1/usage/forget')).toHaveLength(2);
    expect(kept().forgetting).toEqual([id(1)]);

    api.state.answer = null;
    const second = open();
    await second.consent.state();
    await settle();
    expect(api.state.forgotten).toEqual([id(1)]);
    expect(kept().forgetting).toEqual([]);
  });

  it('asks for the deletion once more the next time den-kit opens when a request with records got no answer', async () => {
    const { open, api, time, kept } = device();
    const first = open();
    await first.consent.set(yes);
    const run = await first.consent.run();
    first.consent.record(run!.id, record(0));
    api.state.answer = request => {
      if (request.path === '/v1/usage/batch') throw new TypeError('Failed to fetch');
      return null;
    };
    await time.advance(SEND.afterMs);
    await first.consent.set({ usage: false, crashes: false });
    await settle();
    expect(api.state.forgotten).toEqual([id(1)]);
    // The receiver may still take the batch that got no answer.
    expect(kept().forgetting).toEqual([id(1)]);
    await time.advance(24 * 60 * 60_000);
    expect(api.state.forgotten).toEqual([id(1)]);

    const second = open();
    await second.consent.state();
    await settle();
    expect(api.state.forgotten).toEqual([id(1), id(1)]);
    expect(kept().forgetting).toEqual([]);
  });

  it('lets go, the next time den-kit opens, of what could not be removed with the no', async () => {
    const { open, api, time, waiting, failing } = device();
    const first = open();
    await first.consent.set(yes);
    const run = await first.consent.run();
    first.consent.record(run!.id, record(0));
    await time.advance(3000);
    failing.add('remove');
    await first.consent.set({ usage: false, crashes: false });
    await settle();
    expect(waiting()).toHaveLength(1);

    failing.delete('remove');
    const second = open();
    await second.consent.state();
    await settle();
    expect(waiting()).toEqual([]);
    expect(api.batches()).toEqual([]);
  });

  it('sends no record that waited from before the no', async () => {
    const { open, api, time, records } = device();
    const first = open();
    await first.consent.set(yes);
    const run = await first.consent.run();
    first.consent.record(run!.id, record(0));
    await time.advance(3000);
    const left = [...records].find(([key]) => key.startsWith(QUEUE_PREFIX))!;
    await first.consent.set({ usage: false, crashes: false });
    await settle();
    // A chunk that the storage still has, as after a crash while it was removed.
    records.set(left[0], left[1]);
    await first.consent.set(yes);
    const second = open();
    await second.consent.run();
    await time.advance(SEND.afterMs);
    expect(api.batches()).toEqual([]);
    expect([...records.keys()].filter(key => key.startsWith(QUEUE_PREFIX))).toEqual([]);
  });
});

describe('crash reports', () => {
  it('are turned on and off with the answer', async () => {
    const { open } = device();
    const { consent, crashes } = open();
    await consent.state();
    await consent.set({ usage: false, crashes: true });
    await consent.set({ usage: true, crashes: true });
    await consent.set({ usage: true, crashes: false });
    expect(crashes).toEqual([false, true, false]);
  });
});

describe('with an account', () => {
  const no = answer(false, false);
  /** Records saved by a host that did not keep revisions or know the account scope. */
  function legacy(is: 'read' | 'unsent', saved: ReturnType<typeof answer>) {
    return device({
      [CONSENT_KEY]: JSON.stringify({
        device: no,
        account: { is, answer: saved },
        install: saved.usage ? { id: id(50), month: '2026-12', runs: 1 } : null,
      }),
    });
  }

  for (const kind of ['usage', 'crashes'] as const) {
    const on = { ...no, [kind]: true };
    const other = kind === 'usage' ? 'crashes' : 'usage';

    for (const timing of ['delayed', 'during save', 'offline restart'] as const)
      for (const enable of [true, false])
        it(`keeps ${other} unchanged when turning ${kind} ${enable ? 'on' : 'off'} before the first account read (${timing})`, async () => {
          const { open, api, storage } = device();
          let page = open();
          await page.consent.set(enable ? no : on);
          await settle();
          api.state.signedIn = true;
          api.state.consent = answer(true, true);
          const reply = hold(api, 'GET');
          await page.account.state();
          await settle();
          if (timing === 'offline restart') {
            api.state.answer = () => api.json(503, {});
            reply(503, {});
            await settle();
          }
          const resume = timing === 'during save' ? pauseWrites(storage) : null;
          const saving = page.consent.set(enable ? on : no, kind);
          await settle();
          if (timing !== 'offline restart') {
            reply(200, { consent: { ...api.state.consent, updated_at: 1 } });
            await settle();
          }
          resume?.();
          await saving;
          await settle();
          if (timing === 'offline restart') {
            api.state.answer = null;
            page = open();
            await page.consent.state();
            await settle();
          }
          expect(api.state.consent).toEqual({ ...answer(true, true), [kind]: enable });
          expect(await page.consent.state()).toMatchObject({ of: 'account', untold: [other] });
          expect(!!(await page.consent.run())).toBe(kind !== 'usage' || enable);
          expect(page.crashes.at(-1)).toBe(kind !== 'crashes' || enable);
          if (kind === 'crashes') expect(api.to('/v1/usage/forget')).toEqual([]);
        });

    it(`keeps the unseen notice for ${other} after editing ${kind} in Settings`, async () => {
      const { open, api } = device();
      const page = open();
      await page.consent.set(no);
      api.state.signedIn = true;
      api.state.consent = answer(true, true);
      await page.account.state();
      await settle();
      expect(await page.consent.state()).toMatchObject({ untold: ['usage', 'crashes'] });
      await page.consent.set({ ...yes, [kind]: false }, kind);
      await settle();
      expect(await page.consent.state()).toMatchObject({ untold: [other] });
      const next = open();
      await next.consent.state();
      await settle();
      expect(await next.consent.state()).toMatchObject({ untold: [other] });
      await next.consent.told();
      expect(await next.consent.state()).toMatchObject({ untold: [] });
    });

    it(`delivers a pending ${kind} opt-out even after a stale signed-out reply`, async () => {
      const { open, api, time } = device();
      const page = open();
      await page.consent.set(no);
      api.state.signedIn = true;
      api.state.consent = answer(true, true);
      const state = api.account.state;
      let finish!: () => void;
      api.account.state = async () => {
        await new Promise<void>(resolve => (finish = resolve));
        return { signedIn: false, features: [] };
      };
      const old = page.account.state();
      await time.advance(10_001);
      api.account.state = state;
      await page.account.state();
      await settle();
      api.state.answer = () => api.json(503, {});
      await page.consent.set({ ...yes, [kind]: false }, kind);
      await settle();
      finish();
      await old;
      await settle();
      expect(await page.consent.state()).toMatchObject({ of: 'account', pending: true });
      api.state.answer = null;
      await time.advance(WAIT.retryMs);
      expect(api.state.consent).toEqual({ ...answer(true, true), [kind]: false });
    });

    for (const existing of [false, true])
      it(`keeps local opt-outs across an account with ${existing ? 'both off' : 'no answer'} until an explicit ${kind} yes`, async () => {
        const { open, api, kept } = legacy('unsent', no);
        api.state.signedIn = true;
        const firstScope = api.state.scope;
        api.state.consent = answer(true, true);
        const first = open();
        await first.consent.state();
        await settle();
        await first.consent.told();
        api.state.scope = 'b'.repeat(64);
        api.state.consent = existing ? no : null;
        await first.account.state();
        await settle();
        expect(api.state.consent).toEqual(no);
        expect(await first.consent.state()).not.toHaveProperty('localOff');
        await expect(first.consent.applyLocalOff!()).rejects.toThrow();
        expect(first.crashes).toEqual([false]);
        expect(await first.consent.run()).toBeNull();
        expect(kept().heldOff).toEqual(['usage', 'crashes']);
        const next = open();
        await next.consent.state();
        await settle();
        api.state.scope = firstScope;
        api.state.consent = answer(true, true);
        await next.account.state();
        await settle();
        expect(await next.consent.state()).toMatchObject({
          localOff: ['usage', 'crashes'],
          usage: null,
          crashes: false,
        });
        expect(next.crashes).toEqual([false]);
        expect(await next.consent.run()).toBeNull();
        expect(api.to('/v1/consent', 'PUT')).toHaveLength(existing ? 0 : 1);
        await next.consent.set(on, kind);
        await settle();
        expect(!!(await next.consent.run())).toBe(on.usage);
        expect(next.crashes.at(-1)).toBe(on.crashes);
        const again = open();
        await again.consent.state();
        await settle();
        expect(!!(await again.consent.run())).toBe(on.usage);
        expect(again.crashes.at(-1)).toBe(on.crashes);
        expect(await again.consent.state()).toMatchObject({
          localOff: [kind === 'usage' ? 'crashes' : 'usage'],
        });
      });

    for (const changed of [false, true])
      it(`edits only ${kind} while both switches are paused and the account ${changed ? 'changes' : 'stays the same'}`, async () => {
        const { open, api } = device();
        const page = open();
        await page.consent.set(no);
        api.state.signedIn = true;
        api.state.consent = answer(true, true);
        await page.account.state();
        await settle();
        const run = await page.consent.run();
        expect(run).not.toBeNull();
        const reply = hold(api, 'GET');
        await page.account.state();
        await settle();
        expect(await page.consent.state()).toMatchObject({
          checking: true,
          usage: null,
          crashes: false,
        });
        await page.consent.set(on, kind);
        await settle();
        expect(await page.consent.run()).toBeNull();
        expect(page.crashes.at(-1)).toBe(false);
        expect(api.to('/v1/usage/forget')).toEqual([]);
        if (changed) {
          api.state.consent = on;
          api.state.updatedAt++;
        }
        reply(200, { consent: { ...api.state.consent, updated_at: api.state.updatedAt } });
        await settle();
        const expected = changed ? on : answer(true, true);
        expect(api.state.consent).toEqual(expected);
        expect(api.to('/v1/consent', 'PUT').map(request => request.body.consent)).toEqual(
          changed ? [] : [expected],
        );
        expect(page.crashes.at(-1)).toBe(expected.crashes);
        expect((await page.consent.run())?.install).toBe(expected.usage ? run!.install : undefined);
        expect(api.to('/v1/usage/forget')).toHaveLength(expected.usage ? 0 : 1);
      });

    for (const cause of ['another sign-in', 'a write conflict'] as const)
      it(`suspends account-only ${kind} during and after a failed recheck following ${cause}`, async () => {
        const { open, api, time } = device();
        const page = open();
        await page.consent.set(no);
        api.state.signedIn = true;
        api.state.consent = answer(true, true);
        await page.account.state();
        await settle();
        const run = await page.consent.run();
        expect(run).not.toBeNull();
        expect(page.crashes.at(-1)).toBe(true);
        let reply: ReturnType<typeof hold>;
        if (cause === 'another sign-in') {
          api.state.scope = 'b'.repeat(64);
          reply = hold(api, 'GET');
          await page.account.state();
        } else {
          const conflict = hold(api, 'PUT');
          await page.consent.set(on);
          await settle();
          reply = hold(api, 'GET');
          api.state.updatedAt++;
          conflict(409, {});
        }
        const suspended = async () => {
          await settle();
          expect(await page.consent.state()).toMatchObject({
            checking: true,
            usage: null,
            crashes: false,
          });
          expect(await page.consent.run()).toBeNull();
          expect(page.crashes.at(-1)).toBe(false);
          page.consent.record(run!.id, record(0));
          await page.flush(1_000);
          expect(api.batches()).toEqual([]);
        };
        await suspended();
        reply(503, {});
        await suspended();
        api.state.consent = on;
        await time.advance(WAIT.retryMs);
        expect(await page.consent.state()).not.toHaveProperty('checking');
        expect(!!(await page.consent.run())).toBe(on.usage);
        expect(page.crashes.at(-1)).toBe(on.crashes);
      });

    it(`applies a local-only ${kind} no to the account without enabling it, even across a retry`, async () => {
      const { open, api, time } = legacy('unsent', no);
      api.state.signedIn = true;
      api.state.consent = on;
      const first = open();
      await first.consent.state();
      await settle();
      await first.consent.told();
      const page = open();
      await page.consent.state();
      await settle();
      expect(await page.consent.state()).toMatchObject({ localOff: [kind] });
      expect(api.to('/v1/consent', 'PUT')).toEqual([]);
      const reply = hold(api, 'PUT');
      await page.consent.applyLocalOff!();
      await settle();
      reply(503, {});
      await settle();
      expect(await page.consent.state()).toMatchObject({ localOff: [kind], pending: true });
      expect(await page.consent.run()).toBeNull();
      await expect(page.consent.applyLocalOff!()).rejects.toThrow();
      await time.advance(WAIT.retryMs);
      expect(api.to('/v1/consent', 'PUT').map(request => request.body.consent)).toEqual([no, no]);
      expect(api.state.consent).toEqual(no);
      expect(await page.consent.state()).toEqual({
        is: 'answered',
        of: 'account',
        usage: null,
        crashes: false,
        untold: [],
      });
      expect(page.crashes).toEqual([false]);
      expect(api.batches()).toEqual([]);
    });

    it(`leaves an unrelated local-only ${kind} opt-out local when editing the other switch`, async () => {
      const { open, api } = legacy('unsent', no);
      api.state.signedIn = true;
      api.state.consent = answer(true, true);
      const page = open();
      await page.consent.state();
      await settle();
      await page.consent.told();
      await page.consent.set({ ...yes, [kind]: false });
      await settle();
      expect(api.state.consent).toEqual(answer(true, true));
      expect(await page.consent.state()).toMatchObject({ localOff: [kind] });
      await page.consent.applyLocalOff!();
      await settle();
      expect(api.state.consent).toEqual({ ...answer(true, true), [kind]: false });
      expect(await page.consent.state()).not.toHaveProperty('localOff');
    });

    it(`keeps a legacy unsent ${kind} no locally until an explicit new choice`, async () => {
      const { open, api } = legacy('unsent', no);
      api.state.signedIn = true;
      api.state.consent = on;
      const first = open();
      await first.consent.state();
      await settle();
      expect(await first.consent.state()).toMatchObject({
        usage: null,
        crashes: false,
        unconfirmed: true,
      });
      expect(first.crashes).toEqual([false]);
      await first.consent.told();
      const next = open();
      await next.consent.state();
      await settle();
      expect(await next.consent.state()).toMatchObject({ usage: null, crashes: false });
      expect(await next.consent.run()).toBeNull();
      expect(next.crashes).toEqual([false]);
      expect(api.to('/v1/consent', 'PUT')).toEqual([]);
      await next.consent.set(on);
      await settle();
      expect(!!(await next.consent.run())).toBe(on.usage);
      expect(next.crashes.at(-1)).toBe(on.crashes);
    });

    it(`never sends an edited legacy account’s ${kind} permission to an empty account`, async () => {
      const { open, api, kept } = legacy('read', answer(true, true));
      api.state.signedIn = true;
      api.state.answer = () => api.json(503, {});
      const page = open();
      await page.consent.state();
      await settle();
      await page.consent.set(on);
      await settle();
      expect(kept().account.fromDevice).toBeUndefined();
      api.state.answer = null;
      await page.account.state();
      await settle();
      expect(api.state.consent).toEqual(no);
      expect(await page.consent.state()).toMatchObject({
        usage: null,
        crashes: false,
        unconfirmed: true,
      });
      expect(await page.consent.run()).toBeNull();
      expect(page.crashes).toEqual([false]);
    });

    it(`keeps the scope and pending ${kind} no across a read from an earlier service`, async () => {
      const { open, api, kept } = device();
      const page = open();
      await page.consent.set(no);
      api.state.signedIn = true;
      api.state.consent = on;
      await page.account.state();
      await settle();
      expect(kept().accountScope).toBe(api.state.scope);
      api.state.answer = () => new Response(JSON.stringify({ consent: { ...on, updated_at: 1 } }));
      await page.account.state();
      await settle();
      expect(kept().accountScope).toBe(api.state.scope);
      await page.consent.set(no);
      await settle();
      expect(kept().accountScope).toBe(api.state.scope);
      expect(api.to('/v1/consent', 'PUT')).toEqual([]);
      api.state.answer = null;
      const next = open();
      await next.consent.state();
      await settle();
      expect(api.state.consent).toEqual(no);
      expect(await next.consent.run()).toBeNull();
      expect(next.crashes).toEqual([false]);
    });
  }

  it('remembers both explicit edits across a restart before the first account read', async () => {
    const { open, api } = device();
    const page = open();
    await page.consent.set(yes);
    await settle();
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    api.state.answer = () => api.json(503, {});
    await page.account.state();
    await settle();
    await page.consent.set(answer(true, false), 'crashes');
    await settle();
    await page.consent.set(no, 'usage');
    await settle();
    api.state.answer = null;
    const restored = open();
    await restored.consent.state();
    await settle();
    expect(api.state.consent).toEqual(no);
    expect(await restored.consent.run()).toBeNull();
    expect(restored.crashes).toEqual([false]);
    expect(await restored.consent.state()).toMatchObject({ of: 'account', untold: [] });
  });

  it('stays paused past the Settings deadline and ignores a superseded identity lookup', async () => {
    const { open, api, time } = device();
    const page = open();
    await page.consent.set(no);
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    await page.account.state();
    await settle();
    const run = await page.consent.run();
    expect(run).not.toBeNull();
    const state = api.account.state;
    let finish!: () => void;
    api.account.state = async () => {
      await new Promise<void>(resolve => (finish = resolve));
      return { signedIn: false, features: [] };
    };
    const first = page.account.state();
    expect(page.crashes.at(-1)).toBe(false);
    await time.advance(WAIT.retryMs);
    page.consent.record(run!.id, record(0));
    await page.flush(1_000);
    expect(api.batches()).toEqual([]);
    expect(api.to('/v1/consent', 'GET')).toHaveLength(1);
    expect(await page.consent.run()).toBeNull();
    api.account.state = state;
    const reply = hold(api, 'GET');
    await page.account.state();
    await settle();
    expect(await page.consent.run()).toBeNull();
    expect(page.crashes.at(-1)).toBe(false);
    reply(200, { consent: { ...api.state.consent, updated_at: 1 } });
    await settle();
    finish();
    await first;
    await settle();
    expect(await page.consent.state()).toMatchObject({ of: 'account', crashes: true });
    expect(await page.consent.run()).not.toBeNull();
    expect(page.crashes).toEqual([false, true, false, true]);
  });

  it('ignores an earlier successful read when the current account cannot be checked', async () => {
    const { open, api } = device();
    const page = open();
    await page.consent.set(no);
    api.state.signedIn = true;
    const earlier = hold(api, 'GET');
    await page.account.state();
    await settle();
    let finish!: () => void;
    api.account.state = async () => {
      await new Promise<void>(resolve => (finish = resolve));
      return { signedIn: true, email: 'next@example.test', features: [] };
    };
    api.state.answer = () => api.json(503, {});
    const lookup = page.account.state();
    earlier(200, { consent: { ...yes, version: CONSENT_VERSION, updated_at: 1 } });
    await settle();
    expect(api.to('/v1/consent', 'GET')).toHaveLength(1);
    expect(page.crashes).toEqual([false]);
    expect(await page.consent.run()).toBeNull();
    finish();
    await lookup;
    await settle();
    expect(api.to('/v1/consent', 'GET')).toHaveLength(2);
    expect(page.crashes).toEqual([false]);
    expect(await page.consent.run()).toBeNull();
  });

  it('suspends account-only sending if neither identity nor consent can be checked', async () => {
    const { open, api, time } = device();
    const page = open();
    await page.consent.set(no);
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    await page.account.state();
    await settle();
    const run = await page.consent.run();
    expect(run).not.toBeNull();
    page.consent.record(run!.id, record(0));
    api.account.state = async () => {
      throw new Error('Unavailable');
    };
    api.state.answer = () => api.json(503, {});
    await expect(page.account.state()).rejects.toThrow('Unavailable');
    await page.flush(1_000);
    expect(api.batches()).toEqual([]);
    expect(await page.consent.run()).toBeNull();
    expect(page.crashes.at(-1)).toBe(false);
    api.state.answer = null;
    await time.advance(WAIT.retryMs);
    expect(await page.consent.run()).not.toBeNull();
    expect(page.crashes.at(-1)).toBe(true);
  });

  it('cannot apply a local restriction while checking or to an account that changed during the save', async () => {
    const { open, storage, api } = legacy('unsent', no);
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    const page = open();
    await page.consent.state();
    await settle();
    const reply = hold(api, 'GET');
    await page.account.state();
    await settle();
    await expect(page.consent.applyLocalOff!()).rejects.toThrow();
    reply(200, { consent: { ...api.state.consent, updated_at: 1 } });
    await settle();
    const resume = pauseWrites(storage);
    const saving = page.consent.applyLocalOff!();
    await settle();
    api.state.scope = 'b'.repeat(64);
    await page.account.state();
    await settle();
    resume();
    await saving;
    await settle();
    expect(api.to('/v1/consent', 'PUT')).toEqual([]);
    expect(await page.consent.state()).toMatchObject({
      unconfirmed: true,
      localOff: ['usage', 'crashes'],
    });
    expect(await page.consent.run()).toBeNull();
    expect(page.crashes).toEqual([false]);
  });

  for (const delayed of [true, false])
    it(`waits for account permission before sending when the first read ${delayed ? 'is delayed' : 'fails'}`, async () => {
      const { open, api, time } = device();
      const page = open();
      await page.consent.set(no);
      api.state.signedIn = true;
      api.state.consent = answer(true, true);
      await page.account.state();
      await settle();
      expect(await page.consent.run()).not.toBeNull();
      expect(page.crashes.at(-1)).toBe(true);
      const reply = delayed ? hold(api, 'GET') : null;
      if (!reply) api.state.answer = () => api.json(503, {});
      const next = open();
      await next.consent.state();
      await settle();
      expect(await next.consent.state()).toMatchObject({ usage: null, crashes: false, untold: [] });
      expect(await next.consent.run()).toBeNull();
      await next.flush(1_000);
      expect(api.batches()).toEqual([]);
      expect(next.crashes).toEqual([false]);
      if (reply) reply(200, { consent: { ...api.state.consent, updated_at: 1 } });
      else {
        api.state.answer = null;
        await time.advance(WAIT.retryMs);
      }
      await settle();
      expect(await next.consent.run()).not.toBeNull();
      expect(next.crashes).toEqual([false, true]);
    });

  it('does not ask a signed-in person whose account has answered, and has them told what is sent', async () => {
    const { open, api } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, false);
    const { consent, crashes } = open();
    expect(await consent.state()).toEqual({
      is: 'answered',
      of: 'account',
      usage: { install: id(1) },
      crashes: false,
      untold: ['usage'],
    });
    expect(await consent.run()).toMatchObject({ began: 'account' });
    await consent.told();
    expect(await consent.state()).toMatchObject({ untold: [] });
    expect(crashes).toEqual([false]);
    expect(api.to('/v1/consent').map(sent => sent.method)).toEqual(['GET']);
  });

  it('asks when the account service does not answer in time, and follows its answer when it comes', async () => {
    const { open, api, time } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    let answerNow = () => {};
    api.state.answer = request =>
      request.path === '/v1/consent'
        ? new Promise<null>(resolve => (answerNow = () => resolve(null)))
        : null;
    const { consent, changes } = open();
    const state = consent.state();
    await settle();
    await time.advance(WAIT.accountMs);
    expect(await state).toEqual({ is: 'asking' });
    answerNow();
    await settle();
    expect(changes.count).toBe(1);
    expect(await consent.state()).toMatchObject({ of: 'account', untold: ['usage', 'crashes'] });
  });

  it('follows the account of a person who signed in outside den-kit, as den-kit opens with an answer of the device', async () => {
    const { open, api } = device();
    const first = open();
    await first.consent.set(yes);
    await settle();

    api.state.signedIn = true;
    api.state.consent = answer(true, false);
    const { consent, crashes, changes } = open();
    // The device's answer is in force until the account's is read: den-kit is not kept waiting for it.
    expect(await consent.state()).toMatchObject({ of: 'device', crashes: true });
    await settle();
    expect(await consent.state()).toMatchObject({
      of: 'account',
      usage: { install: id(1) },
      crashes: false,
    });
    expect(crashes).toEqual([true, false]);
    expect(changes.count).toBe(1);
  });

  it('does not take what the account service said as den-kit opened for a sign-in once the person is seen to sign out', async () => {
    const { open, api } = device();
    const first = open();
    await first.consent.set(yes);
    await settle();

    api.state.signedIn = true;
    api.state.consent = answer(true, false);
    let answerNow: () => void = () => {};
    const slow: Account = {
      ...api.account,
      async state() {
        const state = await api.account.state();
        await new Promise<void>(resolve => (answerNow = resolve));
        return state;
      },
    };
    const { consent, account } = open({ account: slow });
    await consent.state();
    await account.signOut();
    await settle();
    answerNow();
    await settle();
    expect(await consent.state()).toMatchObject({ of: 'device', crashes: true });
    expect(api.to('/v1/consent')).toEqual([]);
  });

  for (const expires of [false, true])
    for (const off of ['usage', 'crashes'] as const)
      it(`keeps ${off} off when the session ${expires ? 'expires' : 'starts'} during a change to the other switch`, async () => {
        const { open, storage, api } = device();
        const { consent, account } = open();
        const oneOff = { ...yes, [off]: false };
        await consent.set(expires ? oneOff : yes);
        api.state.consent = expires ? answer(true, true) : answer(oneOff.usage, oneOff.crashes);
        if (expires) {
          api.state.signedIn = true;
          await account.state();
        }
        await settle();
        expect(await consent.state()).toMatchObject({
          usage: { install: expect.any(String) },
          crashes: true,
        });

        // The host is still saving the choice when it learns about the change of session.
        const resume = pauseWrites(storage);
        const saving = consent.set({ usage: off === 'usage', crashes: off === 'crashes' });
        await settle();
        api.state.signedIn = !expires;
        await account.state();
        await settle();
        expect(await consent.state()).toMatchObject({
          of: expires ? 'device' : 'account',
          ...(off === 'usage' ? { usage: null } : { crashes: false }),
        });
        resume();
        await saving;
        await settle();
        expect(await consent.state()).toMatchObject({ usage: null, crashes: false });
        expect(await consent.run()).toBeNull();
        expect(api.state.consent).toEqual(answer(expires, expires));
        const again = open();
        await again.consent.state();
        await settle();
        expect(await again.consent.state()).toMatchObject({ usage: null, crashes: false });
        expect(again.crashes).toEqual([false]);
        // A fresh, explicit yes with no intervening change still takes effect.
        await again.consent.set(yes);
        await settle();
        expect(await again.consent.run()).not.toBeNull();
        expect(again.crashes.at(-1)).toBe(true);
        expect(api.state.consent).toEqual(answer(true, true));
      });

  for (const kind of ['usage', 'crashes'] as const)
    for (const delayed of [false, true])
      it(`keeps a new ${kind} yes when the first account write finishes ${delayed ? 'after' : 'before'} the save`, async () => {
        const { open, api, storage } = device();
        const { consent, account } = open();
        const no = answer(false, false);
        await consent.set(no);
        await settle();
        const resume = pauseWrites(storage);
        const edit = { ...no, [kind]: true };
        const saving = consent.set(edit);
        await settle();
        const reply = delayed ? hold(api, 'PUT') : null;
        api.state.signedIn = true;
        await account.state();
        await settle();
        expect(api.to('/v1/consent', 'PUT')[0]!.body.consent).toEqual(no);
        resume();
        await saving;
        if (reply) {
          api.state.consent = no;
          reply(200, { consent: { ...no, updated_at: 1 } });
        }
        await settle();
        expect(api.state.consent).toEqual(edit);
        expect((await consent.state()).unconfirmed).toBeFalsy();
        await account.signOut();
        expect(await open().consent.state()).toMatchObject({
          usage: edit.usage ? { install: expect.any(String) } : null,
          crashes: edit.crashes,
        });
      });

  it('gives the account the answer of the device when the person signs in and the account has none', async () => {
    const { open, api, kept } = device();
    const { consent, account } = open();
    await consent.set(yes);
    const run = await consent.run();
    api.state.signedIn = true;
    expect(await account.state()).toMatchObject({ signedIn: true });
    await settle();
    expect(api.to('/v1/consent').map(sent => [sent.method, sent.type, sent.body])).toEqual([
      ['GET', null, null],
      [
        'PUT',
        'application/json',
        {
          consent: answer(true, true),
          if_updated_at: null,
          if_scope: api.state.scope,
          write_id: expect.any(String),
        },
      ],
    ]);
    expect(api.state.consent).toEqual(answer(true, true));
    expect(kept().account).toEqual({
      is: 'read',
      answer: answer(true, true),
      updatedAt: 1,
      fromDevice: true,
    });
    // The same install goes on, and so does its run: what it sent before is linked with the rest.
    expect(await consent.state()).toMatchObject({ of: 'account', usage: { install: id(1) } });
    expect(await consent.run()).toBe(run);
  });

  it('follows the account when the person signs in and it has an answer: its no stops the device and has what it sent deleted', async () => {
    const { open, api, time, waiting, kept } = device();
    const { consent, account, changes } = open();
    await consent.set(yes);
    const run = await consent.run();
    consent.record(run!.id, record(0));
    await time.advance(3000);
    api.state.signedIn = true;
    api.state.consent = answer(false, false);
    await account.state();
    await settle();
    expect(await consent.state()).toMatchObject({ of: 'account', usage: null, crashes: false });
    expect(changes.count).toBe(2);
    expect(waiting()).toEqual([]);
    await time.advance(10 * SEND.afterMs);
    expect(api.batches()).toEqual([]);
    // The account's no is the person's: what the device sent under its own yes is deleted too.
    expect(api.state.forgotten).toEqual([id(1)]);
    expect(kept()).toMatchObject({ install: null, used: [], forgetting: [] });
  });

  it('reads the account answer again when den-kit opens, and each time the account is checked', async () => {
    const { open, api } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    const first = open();
    await first.consent.state();
    await first.consent.told();
    api.state.consent = answer(false, true);
    const second = open();
    await second.consent.state();
    await settle();
    expect(await second.consent.state()).toMatchObject({ usage: null, crashes: true });
    api.state.consent = answer(true, true);
    await second.account.state();
    await settle();
    const state = await second.consent.state();
    expect(state).toMatchObject({ of: 'account', untold: ['usage'] });
    expect(state.is === 'answered' && state.usage?.install).not.toBe(id(1));
  });

  it('gives the account an answer changed here, and its no has the account service delete what was sent', async () => {
    const { open, api, kept } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    const { consent } = open();
    await consent.state();
    await consent.set({ usage: false, crashes: true });
    await settle();
    expect(api.state.consent).toEqual(answer(false, true));
    expect(api.state.forgotten).toEqual([id(1)]);
    expect(kept()).toMatchObject({
      account: { is: 'read', answer: answer(false, true) },
      forgetting: [],
    });
  });

  it('sends an answer that did not reach the account service again, at once when the person changes it again', async () => {
    const { open, api, time, kept } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    const { consent } = open();
    await consent.state();
    api.state.answer = request =>
      request.path === '/v1/consent' && request.method === 'PUT' ? api.json(503, {}) : null;
    await consent.set({ usage: true, crashes: false });
    await settle();
    expect(kept().account).toEqual({
      is: 'unsent',
      answer: answer(true, false),
      updatedAt: 1,
      turnedOff: ['crashes'],
      attempt: { id: api.to('/v1/consent', 'PUT')[0]!.body.write_id, answer: answer(true, false) },
    });
    // What is given here stays in force.
    expect(await consent.state()).toMatchObject({ of: 'account', crashes: false });
    await time.advance(WAIT.retryMs);
    expect(api.to('/v1/consent', 'PUT')).toHaveLength(2);
    api.state.answer = null;
    await consent.set({ usage: true, crashes: true });
    await settle();
    expect(api.state.consent).toEqual(answer(true, true));
    expect(kept().account).toEqual({ is: 'read', answer: answer(true, true), updatedAt: 2 });
  });

  for (const reopen of [false, true])
    it(`honors a later account no on ${reopen ? 'reopening' : 'retry'} without sending a stale yes`, async () => {
      const { open, api, time } = device();
      api.state.signedIn = true;
      api.state.consent = answer(true, true);
      const first = open(reopen ? { later: () => () => {} } : {});
      await first.consent.state();
      api.state.answer = () => {
        throw new TypeError('Offline');
      };
      await first.consent.set({ usage: true, crashes: false });
      await settle();
      api.sent.length = 0;
      api.state.consent = answer(false, false);
      api.state.updatedAt = 2;
      api.state.answer = null;
      const next = reopen ? open() : first;
      await next.consent.state();
      await time.advance(WAIT.retryMs);
      // Publish the deliberate crash opt-out even though both are off elsewhere.
      expect(api.to('/v1/consent', 'PUT').map(r => r.body)).toEqual([
        {
          consent: answer(false, false),
          if_updated_at: 2,
          if_scope: api.state.scope,
          write_id: expect.any(String),
        },
      ]);
      expect(await next.consent.state()).toMatchObject({
        of: 'account',
        usage: null,
        crashes: false,
      });
      expect(await next.consent.run()).toBeNull();
      expect(api.state.forgotten).toEqual([id(1)]);
    });

  for (const kind of ['usage', 'crashes'] as const)
    for (const retry of ['timer', 'restart', 'sign-out'])
      it(`publishes a second device’s matching ${kind} no ahead of an older yes on ${retry}`, async () => {
        const { open, api, time } = device();
        const no = answer(false, false);
        const on = { ...no, [kind]: true };
        const first = open(retry === 'restart' ? { later: () => () => {} } : {});
        await first.consent.set(on);
        await settle();
        api.state.signedIn = true;
        api.state.consent = on;
        await first.account.state();
        await settle();
        const second = device().open({ account: api.account });
        await first.consent.state();
        await second.consent.state();
        expect(api.to('/v1/consent', 'PUT')).toEqual([]);
        await first.consent.set(no);
        await settle();
        const revision = api.state.updatedAt;
        api.state.answer = () => api.json(503, {});
        await first.consent.set(on);
        await settle();
        api.state.answer = null;
        // The other device still shows on. Changing it to off is a new choice.
        await second.consent.set(no);
        await settle();
        expect(api.state.updatedAt).toBeGreaterThan(revision);
        expect(api.to('/v1/consent', 'PUT')[1]!.body).toMatchObject({
          consent: no,
          if_updated_at: revision,
        });
        const page = retry === 'restart' ? open() : first;
        if (retry === 'timer') await time.advance(WAIT.retryMs);
        if (retry === 'restart') await page.consent.state();
        if (retry === 'sign-out') await page.account.signOut();
        await settle();
        expect(api.to('/v1/consent', 'PUT')).toHaveLength(2);
        expect(api.state.consent).toEqual(no);
        expect(await page.consent.state()).toMatchObject({ usage: null, crashes: false });
        expect(await page.consent.run()).toBeNull();
      });

  for (const kind of ['usage', 'crashes'] as const)
    for (const path of ['reopen', 'save', 'expire', 'between requests'])
      it(`keeps a pending ${kind} yes out of another account on ${path}`, async () => {
        const { open, api, storage, kept } = device();
        const no = answer(false, false);
        let page = open();
        await page.consent.set(no);
        api.state.signedIn = true;
        api.state.consent = no;
        await page.account.state();
        await settle();
        const switchAccount = () => {
          api.state.scope = 'b'.repeat(64);
          api.state.signedIn = true;
          // The new account can even have the very same revision.
          api.state.consent = path === 'between requests' ? no : null;
        };
        const on = { ...no, [kind]: true };
        if (path === 'reopen') {
          api.state.answer = () => api.json(503, {});
          await page.consent.set(on);
          await settle();
          switchAccount();
          api.state.answer = null;
          page = open();
          await page.consent.state();
        } else if (path === 'between requests') {
          api.state.answer = request => {
            if (request.method === 'PUT') {
              switchAccount();
              api.state.answer = null;
            }
            return null;
          };
          await page.consent.set(on);
        } else {
          const resume = pauseWrites(storage);
          const saving = page.consent.set(on);
          await settle();
          if (path === 'expire') {
            api.state.signedIn = false;
            await page.account.state();
            await settle();
          }
          switchAccount();
          await page.account.state();
          await settle();
          resume();
          await saving;
        }
        await settle();
        expect(api.state.consent).toEqual(no);
        expect(kept().device).toEqual(no);
        expect(kept().accountScope).toBe(api.state.scope);
        for (const request of api.to('/v1/consent', 'PUT'))
          if (request.body.if_scope === api.state.scope) expect(request.body.consent).toEqual(no);
        const expected = { usage: null, crashes: false, unconfirmed: true };
        expect(await page.consent.state()).toMatchObject(expected);
        expect(await page.consent.run()).toBeNull();
        expect(await open().consent.state()).toMatchObject(expected);
      });

  it('publishes a repeated no even when an earlier identical write lost its reply', async () => {
    const { open, api } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, false);
    const { consent } = open();
    await consent.state();
    const no = answer(false, false);
    api.state.answer = request => {
      if (request.method !== 'PUT') return null;
      api.state.consent = no;
      api.state.updatedAt++;
      api.state.writeId = request.body.write_id;
      throw new TypeError('Lost reply');
    };
    await consent.set(no);
    await settle();
    const revision = api.state.updatedAt;
    api.state.answer = () => api.json(503, {});
    await consent.set(answer(true, false));
    await settle();
    await consent.set(no);
    await settle();
    api.state.answer = null;
    const again = open();
    await again.consent.state();
    await settle();
    expect(api.to('/v1/consent', 'PUT')[1]!.body).toMatchObject({
      consent: no,
      if_updated_at: revision,
    });
    expect(api.state.updatedAt).toBeGreaterThan(revision);
    expect(await again.consent.run()).toBeNull();
  });

  it('keeps a no pending through a service rollback without falling back to an unguarded write', async () => {
    const { open, api, time, kept } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    const { consent } = open();
    await consent.state();
    api.state.answer = () =>
      new Response(JSON.stringify({ consent: { ...api.state.consent, updated_at: 1 } }));
    await consent.set({ usage: false, crashes: true });
    await settle();
    expect(api.to('/v1/consent', 'PUT')).toEqual([]);
    expect(kept().account.is).toBe('unsent');
    api.state.answer = null;
    await time.advance(WAIT.retryMs);
    expect(api.state.consent).toEqual(answer(false, true));
    expect(api.to('/v1/consent', 'PUT')[0]!.body.if_scope).toBe(api.state.scope);
  });

  for (const retry of ['timer', 'restart', 'sign-out'])
    it(`merges an opt-out made between the read and the write on ${retry}`, async () => {
      const { open, api, time } = device();
      api.state.signedIn = true;
      api.state.consent = answer(true, true);
      const first = open(retry === 'restart' ? { later: () => () => {} } : {});
      await first.consent.state();
      api.state.answer = () => api.json(503, {});
      await first.consent.set({ usage: true, crashes: false });
      await settle();
      api.sent.length = 0;
      api.state.answer = request => {
        if (request.method === 'PUT' && api.state.updatedAt === 1) {
          api.state.consent = answer(false, true);
          api.state.updatedAt++;
        }
        return null;
      };
      if (retry === 'timer') await time.advance(WAIT.retryMs);
      if (retry === 'restart') await open().consent.state();
      if (retry === 'sign-out') await first.account.signOut();
      await settle();
      expect(api.to('/v1/consent').map(r => r.method)).toEqual(['GET', 'PUT', 'GET', 'PUT']);
      expect(api.to('/v1/consent', 'PUT').map(r => r.body)).toEqual([
        {
          consent: answer(true, false),
          if_updated_at: 1,
          if_scope: api.state.scope,
          write_id: expect.any(String),
        },
        {
          consent: answer(false, false),
          if_updated_at: 2,
          if_scope: api.state.scope,
          write_id: expect.any(String),
        },
      ]);
      expect(api.state.consent).toEqual(answer(false, false));
    });

  it('keeps the edit through repeated conflicts without an immediate retry loop', async () => {
    const { open, api, time, kept } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    const { consent } = open();
    await consent.state();
    api.state.answer = request => {
      if (request.method === 'PUT') api.state.updatedAt++;
      return null;
    };
    await consent.set({ usage: false, crashes: true });
    await settle();
    expect(api.to('/v1/consent', 'PUT')).toHaveLength(2);
    expect(kept().account).toEqual({
      is: 'unsent',
      answer: answer(false, true),
      turnedOff: ['usage'],
      updatedAt: 3,
    });
    api.state.answer = null;
    await time.advance(WAIT.retryMs);
    expect(api.state.consent).toEqual(answer(false, true));
  });

  for (const reopen of [true, false])
    for (const other of [true, false])
      it(`${other ? 'keeps a second device’s no' : 'honors an explicit yes'} after losing a reply on ${reopen ? 'restart' : 'retry'}`, async () => {
        const { open, api, time } = device();
        api.state.signedIn = true;
        api.state.consent = answer(true, false);
        const first = open(reopen ? { later: () => () => {} } : {});
        await first.consent.state();
        api.state.answer = request => {
          if (request.method !== 'PUT') return null;
          api.state.consent = request.body.consent;
          api.state.updatedAt++;
          api.state.writeId = request.body.write_id;
          throw new TypeError('Lost reply');
        };
        await first.consent.set({ usage: false, crashes: false });
        await settle();
        const off = api.state.writeId;
        expect(off).toBeDefined();
        api.state.answer = () => api.json(503, {});
        await first.consent.set({ usage: true, crashes: false });
        await settle();
        if (other) {
          // An identical answer from an older client has no write ID.
          api.state.updatedAt++;
          api.state.writeId = undefined;
        }
        api.state.answer = null;
        const next = reopen ? open() : first;
        await next.consent.state();
        // Both the original reply and the read for the new choice failed.
        await time.advance(2 * WAIT.retryMs);
        const state = await next.consent.state();
        expect(api.state.consent).toEqual(answer(!other, false));
        expect(api.to('/v1/consent', 'PUT')).toHaveLength(other ? 1 : 2);
        expect(api.state.writeId).not.toBe(off);
        expect(!!state.unconfirmed).toBe(other);
        expect(!!(await next.consent.run())).toBe(!other);
      });

  it('retries an offline yes against the unchanged answer after reopening', async () => {
    const { open, api } = device();
    api.state.signedIn = true;
    api.state.consent = answer(false, false);
    const first = open({ later: () => () => {} });
    await first.consent.state();
    api.state.answer = () => api.json(503, {});
    await first.consent.set(yes);
    await settle();
    api.state.answer = null;
    await open().consent.state();
    await settle();
    expect(api.state.consent).toEqual(answer(true, true));
  });

  it('retries an opt-out before sign-out without waiting for the next scheduled retry', async () => {
    const { open, api, time } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    const { consent, account } = open();
    await consent.state();
    api.state.answer = request => (request.method === 'PUT' ? api.json(503, {}) : null);
    await consent.set({ usage: false, crashes: false });
    await time.advance(5000);
    expect(api.state.consent).toEqual(answer(true, true));
    api.state.answer = null;
    expect(await account.signOut()).toBeUndefined();
    expect(api.state.consent).toEqual(answer(false, false));
    expect(api.state.signedIn).toBe(false);
    await time.advance(WAIT.retryMs);
    expect(api.to('/v1/consent', 'PUT')).toHaveLength(2);
  });

  it('lets a batch finish and sends the pending no once before signing out', async () => {
    const { open, api, time } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    const { consent, account } = open();
    await consent.state();
    api.state.answer = request =>
      request.path === '/v1/usage/batch'
        ? new Promise<null>(resolve => void time.later(() => resolve(null), 8000))
        : null;
    const run = await consent.run();
    consent.record(run!.id, record(0));
    await time.advance(SEND.afterMs + 500);
    await consent.set({ usage: false, crashes: false });
    await time.advance(3000);
    const out = account.signOut();
    await settle();
    expect(api.state.signedIn).toBe(true);
    await time.advance(5000);
    expect(await out).toBeUndefined();
    expect(api.state.signedIn).toBe(false);
    expect(api.state.consent).toEqual(answer(false, false));
    expect(api.to('/v1/consent', 'PUT')).toHaveLength(1);
  });

  it('reports an unconfirmed change without blocking sign-out or sending it to the next account', async () => {
    const { open, api, time } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    const { consent, account } = open();
    await consent.state();
    api.state.answer = request => (request.method === 'PUT' ? api.json(503, {}) : null);
    await consent.set({ usage: false, crashes: false });
    await settle();
    await account.signOut();
    expect(await consent.state()).toMatchObject({ unconfirmed: true });
    expect(api.state.signedIn).toBe(false);
    api.state.answer = null;
    api.state.signedIn = true;
    await account.state();
    await time.advance(WAIT.retryMs);
    expect(api.state.consent).toEqual(answer(true, true));
  });

  it('keeps the notice across automatic checks and reopening after the session expires', async () => {
    const { open, api } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    const { consent } = open();
    await consent.state();
    api.state.answer = () => api.json(503, {});
    await consent.set({ usage: false, crashes: false });
    await settle();
    api.state.signedIn = false;
    api.state.answer = null;
    const expired = open();
    await expired.consent.state();
    await settle();
    expect(await expired.consent.state()).toMatchObject({ unconfirmed: true });
    const again = open();
    expect(await again.account.state()).toMatchObject({ signedIn: false });
    expect(await again.consent.state()).toMatchObject({ unconfirmed: true });
    await again.consent.told();
    await settle();
    expect((await open().consent.state()).unconfirmed).toBeFalsy();
    expect(api.state.consent).toEqual(answer(true, true));
  });

  it('goes on under a new install ID after a sign-out, and still sends what waited from before', async () => {
    const { open, api, time } = device();
    api.state.signedIn = true;
    const { consent, account, changes } = open();
    await consent.state();
    await consent.set(yes);
    const before = await consent.run();
    consent.record(before!.id, record(0));
    await account.signOut();
    await settle();
    // The pending choice, its confirmation, then the device answer at sign-out.
    expect(changes.count).toBe(3);
    const after = await consent.run();
    expect(after).toMatchObject({ began: 'signout' });
    expect(after!.install).not.toBe(id(1));
    expect(await consent.state()).toMatchObject({
      of: 'device',
      usage: { install: after!.install },
    });
    consent.record(before!.id, record(1));
    consent.record(after!.id, record(0));
    await time.advance(SEND.afterMs);
    expect(api.batches().map(batch => [batch.body.install, batch.body.records])).toEqual([
      [id(1), [record(0)]],
      [after!.install, [record(0)]],
    ]);
  });

  it('starts no run under an install ID that the storage could not keep', async () => {
    const { open, api, time, failing } = device();
    api.state.signedIn = true;
    const { consent, account } = open();
    await consent.state();
    await consent.set(yes);
    const before = await consent.run();
    failing.add('write');
    await account.signOut();
    await settle();
    // The device's own yes is in force again, under an ID that only this page knows.
    const state = await consent.state();
    expect(state).toMatchObject({ of: 'device' });
    expect(state.is === 'answered' && state.usage?.install).not.toBe(before!.install);
    expect(await consent.run()).toBeNull();
    await time.advance(10 * SEND.afterMs);
    expect(api.batches()).toEqual([]);
    // The next time den-kit opens, the sign-out is seen again, and the ID it makes is kept.
    failing.delete('write');
    const next = open();
    await next.consent.state();
    await settle();
    expect(await next.consent.run()).toMatchObject({ began: 'signout' });
  });

  it('keeps both kinds off after another device turns them off and this session expires', async () => {
    const { open, api, time } = device();
    const first = open();
    await first.consent.set(yes);
    api.state.signedIn = true;
    await first.account.state();
    await settle();
    expect(api.state.consent).toEqual(answer(true, true));

    api.state.consent = answer(false, false);
    const second = open();
    await second.consent.state();
    await settle();
    expect(await second.consent.state()).toMatchObject({
      of: 'account',
      usage: null,
      crashes: false,
    });

    api.state.signedIn = false;
    const expired = open();
    await expired.consent.state();
    await settle();
    expect(await expired.consent.state()).toMatchObject({
      of: 'device',
      usage: null,
      crashes: false,
    });
    expect(expired.crashes).toEqual([false]);
    expect(await expired.consent.run()).toBeNull();
    await time.advance(SEND.afterMs);
    expect(api.batches()).toEqual([]);
  });

  it('takes a session that has ended as a sign-out', async () => {
    const { open, api } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    await open().consent.state();
    api.state.signedIn = false;
    const second = open();
    await second.consent.state();
    await settle();
    // The device was never asked itself.
    expect(await second.consent.state()).toEqual({ is: 'asking' });
  });

  /** The next such request for the account's answer gets no answer until the test gives one. */
  function hold(api: ReturnType<typeof service>, method: 'GET' | 'PUT') {
    let give: (response: Response) => void = () => {};
    let held = false;
    api.state.answer = request => {
      if (held || request.path !== '/v1/consent' || request.method !== method) return null;
      held = true;
      return new Promise<Response>(resolve => (give = resolve));
    };
    return (status: number, body: unknown) => give(api.json(status, body));
  }

  for (const off of ['usage', 'crashes'] as const)
    it(`keeps a new ${off} no when the account is read and expires during the same save`, async () => {
      const { open, api, storage } = device();
      const { consent, account } = open();
      await consent.set(yes);
      await settle();
      const reply = hold(api, 'GET');
      api.state.signedIn = true;
      await account.state();
      await settle();
      const resume = pauseWrites(storage);
      const saving = consent.set({ usage: off === 'usage', crashes: off === 'crashes' });
      await settle();
      reply(200, { consent: { ...answer(true, true), [off]: false, updated_at: 1 } });
      await settle();
      expect(await consent.state()).toMatchObject({
        of: 'account',
        ...(off === 'usage' ? { usage: null } : { crashes: false }),
      });
      api.state.signedIn = false;
      await account.state();
      await settle();
      resume();
      await saving;
      await settle();
      const expected = { of: 'device', usage: null, crashes: false, unconfirmed: true };
      expect(await consent.state()).toMatchObject(expected);
      expect(await consent.run()).toBeNull();
      expect(await open().consent.state()).toMatchObject(expected);
    });

  it('keeps an explicit device yes when the first account read is still pending', async () => {
    const { open, api, storage } = device();
    const { consent, account } = open();
    await consent.set({ usage: false, crashes: false });
    await settle();
    const resume = pauseWrites(storage);
    const saving = consent.set(yes);
    await settle();
    const reply = hold(api, 'GET');
    api.state.signedIn = true;
    await account.state();
    await settle();
    resume();
    await saving;
    reply(200, { consent: null });
    await settle();
    expect(api.state.consent).toEqual(answer(true, true));
    await account.signOut();
    expect(await consent.state()).toMatchObject({
      of: 'device',
      usage: { install: expect.any(String) },
      crashes: true,
    });
  });

  for (const other of [true, false])
    it(`recognizes ${other ? 'a competing' : 'its own'} identical no while saving a later yes`, async () => {
      const { open, api, storage } = device();
      api.state.signedIn = true;
      api.state.consent = answer(true, false);
      const { consent } = open();
      await consent.state();
      const reply = hold(api, 'PUT');
      await consent.set({ usage: false, crashes: false });
      await settle();
      const resume = pauseWrites(storage);
      const saving = consent.set({ usage: true, crashes: false });
      await settle();
      api.state.consent = answer(false, false);
      api.state.updatedAt++;
      if (other) reply(409, { error: 'consent_changed' });
      else {
        api.state.writeId = api.to('/v1/consent', 'PUT')[0]!.body.write_id;
        reply(200, {
          consent: {
            ...api.state.consent,
            updated_at: api.state.updatedAt,
            write_id: api.state.writeId,
          },
        });
      }
      await settle();
      resume();
      await saving;
      await settle();
      expect(api.state.consent).toEqual(answer(!other, false));
      expect(!!(await consent.run())).toBe(!other);
    });

  it('sends the second switch before sign-out even when the first write is still in flight', async () => {
    const { open, api } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    const { consent, account } = open();
    await consent.state();
    const reply = hold(api, 'PUT');
    await consent.set({ usage: true, crashes: false });
    await settle();
    await consent.set({ usage: false, crashes: false });
    const out = account.signOut();
    await settle();
    expect(api.state.signedIn).toBe(true);
    api.state.consent = answer(true, false);
    reply(200, { consent: { ...api.state.consent, updated_at: 1 } });
    expect(await out).toBeUndefined();
    expect(api.state.consent).toEqual(answer(false, false));
    expect(api.to('/v1/consent', 'PUT')).toHaveLength(2);
  });

  it('does not follow an answer of the account that comes after the person signed out', async () => {
    const { open, api, time, kept } = device();
    const { consent, account, crashes } = open();
    await consent.set({ usage: false, crashes: false });
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    const give = hold(api, 'GET');
    await account.state();
    await settle();
    await account.signOut();
    await settle();
    // The account service had answered before the sign-out.
    give(200, { consent: answer(true, true) });
    await settle();
    expect(await consent.state()).toEqual({
      is: 'answered',
      of: 'device',
      usage: null,
      crashes: false,
      untold: [],
    });
    expect(kept()).toMatchObject({ account: null, install: null });
    expect(crashes).toEqual([false]);
    expect(await consent.run()).toBeNull();
    // Nobody is signed in: the account service is not asked again.
    await time.advance(10 * WAIT.retryMs);
    expect(api.to('/v1/consent')).toHaveLength(1);
  });

  it('reads the answer again when the person signed out and in while the account service was asked', async () => {
    const { open, api } = device();
    const { consent, account } = open();
    await consent.set(yes);
    api.state.signedIn = true;
    const give = hold(api, 'GET');
    await account.state();
    await settle();
    await account.signOut();
    await settle();
    // Another account, whose answer is no.
    api.state.signedIn = true;
    api.state.consent = answer(false, false);
    await account.state();
    await settle();
    give(200, { consent: answer(true, true) });
    await settle();
    expect(await consent.state()).toMatchObject({ of: 'account', usage: null, crashes: false });
    expect(api.to('/v1/consent', 'GET')).toHaveLength(2);
  });

  it('does not take what the account service says of an earlier session as a sign-out', async () => {
    const { open, api, kept, time } = device();
    const { consent, account } = open();
    await consent.set(yes);
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    await account.state();
    await settle();
    const give = hold(api, 'PUT');
    await consent.set({ usage: true, crashes: false });
    await settle();
    const out = account.signOut();
    await settle();
    await time.advance(WAIT.signOutMs);
    await out;
    expect(await consent.state()).toMatchObject({ unconfirmed: true });
    await settle();
    api.state.signedIn = true;
    await account.state();
    await settle();
    const install = kept().install.id;
    // The account service took up the change after the earlier session had ended.
    give(401, { error: 'not_signed_in' });
    await settle();
    expect(await consent.state()).toMatchObject({ of: 'account', usage: { install } });
  });

  it('lets go of what an earlier launch left when the account says no before a run begins', async () => {
    const { open, api, waiting } = device();
    const first = open();
    await first.consent.set(yes);
    const run = await first.consent.run();
    api.state.answer = request => (request.path === '/v1/usage/batch' ? api.json(503, {}) : null);
    first.consent.record(run!.id, record(0));
    await first.flush(1000);
    expect(waiting()).toHaveLength(1);
    const asked = api.batches().length;

    api.state.answer = null;
    api.state.signedIn = true;
    api.state.consent = answer(false, false);
    const second = open();
    await second.account.state();
    await settle();
    expect(await second.consent.state()).toMatchObject({ of: 'account', usage: null });
    expect(waiting()).toEqual([]);
    expect(api.batches()).toHaveLength(asked);
    expect(api.state.forgotten).toEqual([id(1)]);
  });

  it('lets go, the next time den-kit opens, of what a sign-out to no answer could not remove, and sends none of it', async () => {
    const { open, api, time, waiting, failing, kept } = device();
    api.state.signedIn = true;
    api.state.consent = answer(true, true);
    const first = open();
    await first.account.state();
    await settle();
    const run = await first.consent.run();
    first.consent.record(run!.id, record(0));
    await time.advance(3000);
    failing.add('remove');
    await first.account.signOut();
    await settle();
    expect(waiting()).toHaveLength(1);
    // Nothing asked for what the install sent to be deleted: its records are still this device's.
    expect(kept()).toMatchObject({ install: null, used: [run!.install], forgetting: [] });

    failing.delete('remove');
    const second = open();
    expect(await second.consent.state()).toMatchObject({ is: 'asking' });
    await settle();
    expect(waiting()).toEqual([]);
    expect(api.batches()).toEqual([]);
  });

  it('asks the account when the receiver refuses its records', async () => {
    const { open, api, time } = device();
    const { consent } = open();
    await consent.set(yes);
    const run = await consent.run();
    consent.record(run!.id, record(0));
    // The person signed in elsewhere in this browser, with an account whose answer is no.
    api.state.signedIn = true;
    api.state.consent = answer(false, false);
    await time.advance(SEND.afterMs);
    expect(await consent.state()).toMatchObject({ of: 'account', usage: null });
  });
});

describe('what the receiver has stopped', () => {
  it('lets go of the records with the stopped names, and tells the next run of them and of what was lost', async () => {
    const { open, api, time } = device();
    const first = open();
    await first.consent.set(yes);
    const one = await first.consent.run();
    api.state.off = ['value.set'];
    first.consent.record(one!.id, record(0, 'value.set'));
    first.consent.record(one!.id, record(1));
    await time.advance(SEND.afterMs);
    // From its answer on: what waits and what comes of that name is let go.
    first.consent.record(one!.id, record(2, 'value.set'));
    first.consent.record(one!.id, record(3, 'value.set'));
    first.consent.record(one!.id, record(4));
    await time.advance(SEND.afterMs);
    expect(api.batches().map(batch => batch.body.records.map((each: any) => each.seq))).toEqual([
      [0, 1],
      [4],
    ]);
    const second = open();
    expect(await second.consent.run()).toMatchObject({
      off: ['value.set'],
      lost: { dropped: 0, invalid: 0, off: 2 },
    });
    // It is said once.
    await settle();
    const third = open();
    expect((await third.consent.run())!.lost).toEqual({ dropped: 0, invalid: 0, off: 0 });
  });

  it('makes no run while the receiver has stopped everything, and asks it each time den-kit opens', async () => {
    const { open, api, time, waiting } = device();
    const first = open();
    await first.consent.set(yes);
    const one = await first.consent.run();
    first.consent.record(one!.id, record(0));
    api.state.off = '*';
    await time.advance(SEND.afterMs);
    first.consent.record(one!.id, record(1));
    await time.advance(SEND.afterMs);
    expect(api.batches()).toHaveLength(1);
    expect(waiting()).toEqual([]);

    const second = open();
    expect(await second.consent.run()).toBeNull();
    expect(api.batches().at(-1)!.body.records).toEqual([]);
    api.state.off = [];
    const third = open();
    expect(await third.consent.run()).toMatchObject({ install: id(1), off: [] });
  });
});

describe('as den-kit closes', () => {
  it('sends what waits when the host asks, for no longer than it says', async () => {
    const { open, api, time } = device();
    const { consent, flush } = open();
    await consent.set(yes);
    const run = await consent.run();
    consent.record(run!.id, record(0));
    await flush(1000);
    expect(api.batches().map(batch => batch.body.records)).toEqual([[record(0)]]);

    let asked = 0;
    api.state.answer = () => {
      asked++;
      return new Promise<Response>(() => {});
    };
    consent.record(run!.id, record(1));
    let done = false;
    void flush(1000).then(() => (done = true));
    await time.advance(999);
    expect([asked, done]).toEqual([1, false]);
    await time.advance(1);
    expect(done).toBe(true);
  });

  it('counts what it lets go of as it sends for the last time, and the next run tells of it', async () => {
    const { open, api, time } = device();
    const first = open();
    await first.consent.set(yes);
    const run = await first.consent.run();
    // No request is answered for as long as a record may wait.
    api.state.answer = () => Promise.reject(new Error('offline'));
    first.consent.record(run!.id, record(0));
    await time.advance(QUEUE_LIMITS.ageMs);
    const asked = api.batches().length;
    api.state.answer = null;
    await first.flush(1000);
    expect(api.batches()).toHaveLength(asked);
    const second = open();
    expect((await second.consent.run())!.lost).toEqual({ dropped: 1, invalid: 0, off: 0 });
  });

  it('sends what waits as a browser page goes away', async () => {
    const { open, api } = device();
    const { consent, followPage, page } = open();
    await consent.set(yes);
    const run = await consent.run();
    consent.record(run!.id, record(0));
    followPage(page);
    // den-kit makes its last records in its own listener, which was added first.
    consent.record(run!.id, record(1));
    page.dispatchEvent(new Event('pagehide'));
    await settle();
    expect(api.batches().map(batch => [batch.keepalive, batch.body.records])).toEqual([
      [true, [record(0), record(1)]],
    ]);
  });

  it('counts what it lets go of as a browser page goes away', async () => {
    const { open, api, time, kept } = device();
    const { consent, followPage, page } = open();
    await consent.set(yes);
    const run = await consent.run();
    followPage(page);
    api.state.answer = () => Promise.reject(new Error('offline'));
    consent.record(run!.id, record(0));
    await time.advance(QUEUE_LIMITS.ageMs);
    const asked = api.batches().length;
    page.dispatchEvent(new Event('pagehide'));
    await settle();
    expect(api.batches()).toHaveLength(asked);
    expect(kept().lost).toEqual({ dropped: 1, invalid: 0, off: 0 });
  });
});
