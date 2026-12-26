// My parts in the session: saved to the browser's storage, so another patch
// (or another tab) can place them; saved again after an undo, a part is still
// the one My part; a newer version is offered with what changes and lands as
// one undo step; files carry them; a full storage says so and loses nothing in
// the patch.
import { describe, expect, it, vi } from 'vite-plus/test';
import {
  AUTOSAVE_KEY,
  KitSession,
  MY_PARTS_KEY,
  RECORD_PREFIX,
  type StorageLike,
} from '../../../src/editor/session.ts';
import { hostRecords } from '../../../src/editor/records.ts';
import type { Storage } from '../../../src/host/index.ts';
import { randomId } from '../../../src/work/schema.ts';
import { starter, type StarterId } from '../../../src/work/starters.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { extractBundle, bundleHash, latest } from '../../../src/work/library.ts';

function memoryStorage(): StorageLike & { data: Map<string, string>; full: boolean } {
  const data = new Map<string, string>();
  return {
    data,
    full: false,
    getItem(key) {
      return data.get(key) ?? null;
    },
    setItem(key, value) {
      if (this.full && key === MY_PARTS_KEY) throw new Error('QuotaExceededError');
      data.set(key, value);
    },
    removeItem(key) {
      data.delete(key);
    },
  };
}
// Each new work claims its own lock, even when two sessions start from the same template.
function freshStarter(id: StarterId) {
  return { ...starter(id, catalog), id: randomId('patch') };
}
function makeSession(storage: StorageLike) {
  const session = new KitSession({
    storage,
    createWorker: () =>
      ({
        postMessage() {},
        terminate() {},
        onmessage: null,
        onerror: null,
        onmessageerror: null,
      }) as never,
    engine: { setParam() {}, setAssets() {}, unload() {}, running: false } as never,
  });
  session.replace(freshStarter('bass'), 'Bass', false);
  return session;
}
/** Group the bass oscillator and filter into a named part. */
function makeTone(session: KitSession, name = 'Tone') {
  const r = session.commit([{ op: 'makePart', ids: ['osc1', 'filter1'], name }]);
  if (!r.ok) throw r.error;
}
function withTone() {
  const storage = memoryStorage();
  const session = makeSession(storage);
  makeTone(session);
  return { session, storage };
}

async function hosted() {
  const backing = memoryStorage();
  const host: Storage = {
    read: async key => backing.getItem(key),
    write: async (key, value) => backing.setItem(key, value),
    remove: async key => backing.removeItem(key),
    keys: async prefix => [...backing.data.keys()].filter(key => key.startsWith(prefix)),
    readContent: async () => null,
    writeContent: async () => undefined,
    listContents: async () => [],
    removeContent: async () => undefined,
  };
  const records = await hostRecords(host, RECORD_PREFIX, key => session.recordNotSaved(key));
  const session = makeSession(records);
  makeTone(session);
  return { session, host, records, backing };
}

function holdMyPartsWrite(host: Storage) {
  let start!: () => void;
  let release!: () => void;
  const started = new Promise<void>(resolve => (start = resolve));
  const gate = new Promise<void>(resolve => (release = resolve));
  const write = host.write;
  host.write = async (key, value) => {
    if (key === MY_PARTS_KEY) {
      start();
      await gate;
    }
    await write(key, value);
  };
  return { started, release };
}

async function otherPartFile() {
  const other = makeSession(memoryStorage());
  makeTone(other, 'Filter');
  await other.saveToMyParts('filter');
  return other.exportMyParts();
}

/** The id of the one My part in `session`. */
const mine = (session: KitSession) => Object.keys(session.myParts.value.parts)[0]!;

describe('My parts in the session', () => {
  it('reuses a shared sound when updating and placing a saved part after reopening', async () => {
    const storage = memoryStorage();
    const session = makeSession(storage);
    const sound = new File(['RIFF\0\0\0\0WAVE'], 'bell.wav', { type: 'audio/wav' });
    const ids = await session.addSamplers([sound], { x: 0, y: 0 });
    const path = 'assets/bell.wav';
    const made = session.commit([
      { op: 'makePart', ids, name: 'Bell' },
      { op: 'addNode', node: { id: 'other', type: 'den.samplePlayer', config: { sound: path } } },
    ]);
    if (!made.ok) throw made.error;
    expect((await session.saveToMyParts('bell')).ok).toBe(true);
    const first = session.doc.value;
    expect(session.commit([{ op: 'setConfig', node: ids[0]!, key: 'loop', value: true }]).ok).toBe(
      true,
    );
    expect((await session.saveToMyParts('bell')).ok).toBe(true);
    session.replace(first, 'First version', false);
    session.saveNow();

    const reopened = makeSession(storage);
    expect(reopened.restore()).toBe(true);
    expect(reopened.updateFromMyParts('bell')).toMatchObject({ ok: true });
    expect(reopened.doc.value.parts.bell!.from?.version).toBe(2);
    expect(reopened.doc.value.files).toEqual(first.files);
    expect(reopened.commit([{ op: 'removeNode', id: 'bell1' }]).ok).toBe(true);
    expect(reopened.placeMyPart(mine(reopened))).toMatchObject({ ok: true });
    expect(reopened.doc.value.nodes[ids[0]!]!.config).toMatchObject({ sound: path, loop: true });
    expect(reopened.doc.value.files).toEqual(first.files);
  });

  it('saved in one patch, placed in another (and another tab sees it); placing the same version again adds a use', async () => {
    const { session, storage } = withTone();
    const saved = await session.saveToMyParts('tone');
    expect(saved).toMatchObject({
      ok: true,
      message: expect.stringMatching(/Saved “Tone” to My parts/),
    });
    const id = mine(session);
    expect(session.doc.value.parts.tone!.from).toMatchObject({ id, version: 1 });
    expect((await session.saveToMyParts('tone')).message).toMatch(/already in My parts \(v1\)/);
    // Another tab, another patch.
    const other = makeSession(storage);
    other.replace(freshStarter('pad'), 'Pad', false);
    expect(Object.keys(other.myParts.value.parts)).toEqual([id]);
    const placed = other.placeMyPart(id, { pos: { x: 0, y: 900 } });
    expect(placed.ok).toBe(true);
    const def = Object.values(other.doc.value.parts).find(p => p.from?.id === id)!;
    expect(def.from!.version).toBe(1);
    const again = other.placeMyPart(id);
    expect(again.ok).toBe(true);
    expect(Object.values(other.doc.value.parts).filter(p => p.from?.id === id)).toHaveLength(1);
    expect(Object.values(other.doc.value.nodes).filter(n => n.part === def.id)).toHaveLength(2);
    expect(other.placeMyPart('nope')).toEqual({
      ok: false,
      message: 'There is no “nope” in My parts.',
    });
    // One undo per placing.
    other.undo();
    other.undo();
    expect(Object.keys(other.doc.value.parts)).toEqual([]);
  });
  it('a newer version is offered (with what changes and whether it was changed here); updating is one undo step', async () => {
    const { session, storage } = withTone();
    await session.saveToMyParts('tone');
    const other = makeSession(storage);
    other.placeMyPart(mine(other));
    const def = Object.values(other.doc.value.parts)[0]!;
    expect(other.myPartStatus(def.id)).toMatchObject({
      newer: null,
      changedHere: false,
      version: 1,
    });
    // v2 at home: a new parameter.
    session.commit([
      { op: 'addNode', node: { id: 'lfo9', type: 'den.lfo', inside: 'tone' } },
      { op: 'addParam', part: 'tone', node: 'lfo9', port: 'rate', label: 'Rate' },
    ]);
    expect((await session.saveToMyParts('tone')).message).toMatch(/as v2/);
    await other.reloadMyParts();
    const status = other.myPartStatus(def.id);
    expect(status.newer?.version).toBe(2);
    expect(status.diff?.params.added).toEqual(['Rate']);
    expect(status.changedHere).toBe(false);
    // Changed here since: said before updating.
    const inner = Object.values(other.doc.value.nodes).find(
      n => n.inside === def.id && n.type === 'den.oscillator',
    )!;
    other.commit([{ op: 'setConfig', node: inner.id, key: 'waveform', value: 'sine' }]);
    expect(other.myPartStatus(def.id).changedHere).toBe(true);
    const before = other.doc.value;
    expect(other.updateFromMyParts(def.id)).toEqual({ ok: true, message: 'Updated to v2.' });
    expect(bundleHash(extractBundle(other.doc.value, def.id))).toBe(
      bundleHash(latest(other.myParts.value.parts[mine(other)]!).bundle),
    );
    expect(other.myPartStatus(def.id)).toMatchObject({
      newer: null,
      changedHere: false,
      version: 2,
    });
    other.undo();
    expect({ ...other.doc.value, revision: 0 }).toEqual({ ...before, revision: 0 });
    expect(other.updateFromMyParts('nope').ok).toBe(false);
  });
  it('a version that comes back under another number is still the one the part came from', async () => {
    // One My part on two machines, then each saves its own v2.
    const { session: a } = withTone();
    await a.saveToMyParts('tone');
    const b = makeSession(memoryStorage());
    await b.importMyParts(await a.exportMyParts());
    b.placeMyPart(mine(b));
    const def = Object.values(b.doc.value.parts)[0]!;
    const inner = Object.values(b.doc.value.nodes).find(
      n => n.inside === def.id && n.type === 'den.oscillator',
    )!;
    b.commit([{ op: 'setConfig', node: inner.id, key: 'waveform', value: 'sine' }]);
    expect((await b.saveToMyParts(def.id)).message).toMatch(/as v2/);
    a.commit([
      { op: 'addNode', node: { id: 'lfo9', type: 'den.lfo', inside: 'tone' } },
      { op: 'addParam', part: 'tone', node: 'lfo9', port: 'rate', label: 'Rate' },
    ]);
    expect((await a.saveToMyParts('tone')).message).toMatch(/as v2/);
    // B's v2 comes to A as v3; B's work, opened at A, came from it and is not behind.
    expect((await a.importMyParts(await b.exportMyParts())).ok).toBe(true);
    expect(a.myParts.value.parts[mine(a)]!.versions.map(v => v.version)).toEqual([1, 2, 3]);
    a.replace(b.doc.value, 'Theirs', false);
    expect(a.myPartStatus(def.id)).toMatchObject({
      entry: { id: mine(a) },
      version: 3,
      newer: null,
      changedHere: false,
    });
    expect(await a.saveToMyParts(def.id)).toEqual({
      ok: true,
      message: '“Tone” is already in My parts (v3).',
    });
    expect(Object.keys(a.myParts.value.parts)).toHaveLength(1);
  });
  it('saved, undone and saved again: still one My part, which the part records again', async () => {
    const { session } = withTone();
    await session.saveToMyParts('tone');
    const id = mine(session);
    session.undo();
    expect(session.doc.value.parts.tone!.from).toBeUndefined();
    expect(await session.saveToMyParts('tone')).toEqual({
      ok: true,
      message: '“Tone” is already in My parts (v1).',
    });
    expect(Object.keys(session.myParts.value.parts)).toEqual([id]);
    expect(session.doc.value.parts.tone!.from).toMatchObject({ id, version: 1 });
    expect(session.myPartStatus('tone')).toMatchObject({ version: 1, changedHere: false });
    expect(session.myPartStatus('tone').entry?.id).toBe(id);
    // Recorded and unchanged: saving changes nothing.
    const doc = session.doc.value;
    expect((await session.saveToMyParts('tone')).message).toBe(
      '“Tone” is already in My parts (v1).',
    );
    expect(session.doc.value).toBe(doc);
  });
  it('files carry My parts; a broken file is refused; removing takes one out', async () => {
    const { session } = withTone();
    await session.saveToMyParts('tone');
    const text = await session.exportMyParts();
    const fresh = makeSession(memoryStorage());
    expect(await fresh.importMyParts(text)).toMatchObject({
      ok: true,
      message: 'My parts: added 1.',
    });
    expect(await fresh.importMyParts(text)).toMatchObject({
      ok: true,
      message: 'Nothing new in that file.',
    });
    expect(await fresh.importMyParts('not json')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Not valid JSON/),
    });
    const id = mine(fresh);
    expect(id).toBe(mine(session));
    expect(await fresh.removeFromMyParts(id)).toBe(true);
    expect(fresh.myParts.value.parts).toEqual({});
    expect(await fresh.removeFromMyParts(id)).toBe(false);
  });
  it("someone else's part of the same name stays its own part: their file adds it next to mine, and their work does not join mine", async () => {
    // Two people make a part from the same blocks, under the name den-kit gives it.
    const a = makeSession(memoryStorage()),
      b = makeSession(memoryStorage());
    a.commit([{ op: 'makePart', ids: ['osc1', 'filter1'] }]);
    b.commit([
      { op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' },
      { op: 'makePart', ids: ['osc1', 'filter1'] },
    ]);
    const defId = Object.keys(a.doc.value.parts)[0]!;
    expect(Object.keys(b.doc.value.parts)).toEqual([defId]);
    await a.saveToMyParts(defId);
    await b.saveToMyParts(defId);
    expect(mine(a)).not.toBe(mine(b));
    const own = b.myParts.value.parts[mine(b)]!;
    // A's file in B's My parts: one more part, and nothing newer for B's own.
    expect(await b.importMyParts(await a.exportMyParts())).toMatchObject({
      ok: true,
      message: 'My parts: added 1.',
    });
    expect(Object.keys(b.myParts.value.parts).sort()).toEqual([mine(a), own.id].sort());
    expect(b.myParts.value.parts[own.id]).toEqual(own);
    expect(b.myPartStatus(defId)).toMatchObject({ entry: own, newer: null, changedHere: false });
    expect(b.updateFromMyParts(defId).ok).toBe(false);
  });
  it('a part whose record names a My part with other contents is not taken as that part; saving it makes its own', async () => {
    // My parts written with an id made from the name alone: two people's "Tone" share the id.
    const stored = async (change: boolean) => {
      const storage = memoryStorage();
      const session = makeSession(storage);
      if (change)
        session.commit([{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' }]);
      session.commit([{ op: 'makePart', ids: ['osc1', 'filter1'], name: 'Tone' }]);
      await session.saveToMyParts('tone');
      const entry = session.myParts.value.parts[mine(session)]!;
      storage.data.set(
        MY_PARTS_KEY,
        JSON.stringify({
          schema: 'den-kit/my-parts',
          version: 1,
          parts: { tone: { ...entry, id: 'tone' } },
        }),
      );
      session.commit([
        {
          op: 'updatePart',
          part: 'tone',
          from: { ...session.doc.value.parts.tone!.from!, id: 'tone' },
        },
      ]);
      return { storage, work: session.doc.value };
    };
    const theirs = await stored(false),
      here = await stored(true);
    // My own work still belongs to my "tone".
    const b = makeSession(here.storage);
    b.replace(here.work, 'Mine', false);
    expect(b.myPartStatus('tone')).toMatchObject({ entry: { id: 'tone' }, changedHere: false });
    // Their work, opened here: its Tone is not mine.
    b.replace(theirs.work, 'Theirs', false);
    expect(b.myPartStatus('tone')).toMatchObject({ entry: null, newer: null, changedHere: false });
    const before = b.myParts.value.parts.tone;
    expect(await b.saveToMyParts('tone')).toEqual({
      ok: true,
      message: 'Saved “Tone” to My parts.',
    });
    expect(b.myParts.value.parts.tone).toEqual(before);
    expect(Object.keys(b.myParts.value.parts)).toHaveLength(2);
    expect(b.myPartStatus('tone').entry?.id).toBe(b.doc.value.parts.tone!.from!.id);
    expect(b.doc.value.parts.tone!.from!.id).not.toBe('tone');
  });
  it('a full storage says so; the patch is untouched', async () => {
    const { session, storage } = withTone();
    storage.full = true;
    const before = session.doc.value;
    const r = await session.saveToMyParts('tone');
    expect(r).toEqual({
      ok: false,
      message: expect.stringMatching(/^My parts could not be saved.*export My parts to a file/),
    });
    expect(r.message).not.toMatch(/browser/i);
    expect(session.doc.value).toBe(before);
    expect(session.myParts.value.parts).toEqual({});
    expect(session.toasts.value.map(t => t.text)).toEqual([r.message]);
  });
  it('a corrupted My parts record starts empty instead of failing', () => {
    const storage = memoryStorage();
    storage.data.set(MY_PARTS_KEY, '{ broken');
    const session = makeSession(storage);
    expect(session.myParts.value.parts).toEqual({});
  });
});

describe('host persistence of My parts', () => {
  it.each(['save', 'import'] as const)(
    'reports a rejected %s and keeps the library that reopens',
    async action => {
      const { session, host, backing } = await hosted();
      await session.saveToMyParts('tone');
      const kept = session.myParts.value;
      session.toasts.value = [];
      session.commit([{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' }]);
      const from = session.doc.value.parts.tone!.from;
      backing.full = true;

      const result =
        action === 'save'
          ? await session.saveToMyParts('tone')
          : await session.importMyParts(await otherPartFile());

      expect(result.ok).toBe(false);
      expect(session.toasts.value.map(t => t.text)).toEqual([result.message]);
      expect(result.message).toMatch(/My parts could not be saved/i);
      expect(result.message).toMatch(/remove/i);
      expect(result.message).toMatch(/export My parts/i);
      expect(session.myParts.value).toEqual(kept);
      expect(session.doc.value.parts.tone!.from).toEqual(from);
      await session.reloadMyParts();
      expect(session.myParts.value).toEqual(kept);
      const reopened = makeSession(await hostRecords(host, RECORD_PREFIX));
      expect(reopened.myParts.value).toEqual(kept);
    },
  );

  it.each(['save', 'import'] as const)(
    'returns a successful %s only after the host keeps it',
    async action => {
      const { session, host } = await hosted();
      const { started, release } = holdMyPartsWrite(host);

      const pending =
        action === 'save'
          ? session.saveToMyParts('tone')
          : session.importMyParts(await otherPartFile());
      let settled = false;
      void Promise.resolve(pending).then(() => (settled = true));
      await started;
      expect(settled).toBe(false);
      expect(session.toasts.value).toEqual([]);
      expect(session.myParts.value.parts).toEqual({});
      release();
      const message = action === 'save' ? 'Saved “Tone” to My parts.' : 'My parts: added 1.';
      expect(await pending).toMatchObject({ ok: true, message });
      expect(session.toasts.value).toMatchObject([{ kind: 'info', text: message }]);
      const reopened = makeSession(await hostRecords(host, RECORD_PREFIX));
      expect(Object.keys(reopened.myParts.value.parts)).toHaveLength(1);
      expect(reopened.myParts.value).toEqual(session.myParts.value);
    },
  );

  it('keeps the name and edits from each save click as versions of the same part', async () => {
    const { session, host } = await hosted();
    const { started, release } = holdMyPartsWrite(host);
    const first = session.saveToMyParts('tone');
    await started;
    expect(
      session.commit([
        { op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' },
        { op: 'updatePart', part: 'tone', name: 'Warm tone' },
      ]).ok,
    ).toBe(true);
    const second = session.saveToMyParts('tone');
    expect(session.commit([{ op: 'updatePart', part: 'tone', name: 'Live tone' }]).ok).toBe(true);

    release();
    expect(await first).toMatchObject({ ok: true, message: 'Saved “Tone” to My parts.' });
    expect(await second).toMatchObject({
      ok: true,
      message: 'Saved “Warm tone” to My parts as v2.',
    });
    const entries = Object.values(session.myParts.value.parts);
    expect(entries).toHaveLength(1);
    const versions = entries[0]!.versions;
    expect(versions.map(v => [v.version, v.bundle.part.name])).toEqual([
      [1, 'Tone'],
      [2, 'Warm tone'],
    ]);
    expect(versions[0]!.bundle.nodes.osc1!.config.waveform).not.toBe('sine');
    expect(versions[1]!.bundle.nodes.osc1!.config.waveform).toBe('sine');
    expect(session.doc.value.parts.tone).toMatchObject({
      name: 'Live tone',
      from: { id: entries[0]!.id, version: 2 },
    });
  });

  it('leaves a part recreated with the same id in the same work untagged', async () => {
    const { session, host } = await hosted();
    const { started, release } = holdMyPartsWrite(host);
    const saving = session.saveToMyParts('tone');
    await started;
    expect(session.commit([{ op: 'unpackPart', node: 'tone1' }]).ok).toBe(true);
    expect(session.doc.value.parts.tone).toBeUndefined();
    expect(
      session.commit([{ op: 'makePart', id: 'tone', name: 'Replacement', ids: ['osc1'] }]).ok,
    ).toBe(true);
    release();

    expect(await saving).toMatchObject({ ok: true, message: 'Saved “Tone” to My parts.' });
    expect(session.doc.value.parts.tone!.from).toBeUndefined();
    expect(Object.values(session.myParts.value.parts).map(part => part.name)).toEqual(['Tone']);
  });

  it('a save finishing after another work opens leaves its same-named part alone', async () => {
    const { session, host } = await hosted();
    const { started, release } = holdMyPartsWrite(host);
    const saving = session.saveToMyParts('tone');
    await started;
    session.replace(freshStarter('bass'), 'Another bass', false);
    makeTone(session);
    release();
    expect(await saving).toMatchObject({ ok: true });
    expect(session.doc.value.parts.tone!.from).toBeUndefined();
    expect(Object.keys(session.myParts.value.parts)).toHaveLength(1);
  });

  it('quitting with a save queued behind an import keeps both the library and the work that refers to it', async () => {
    const { session, host, records } = await hosted();
    const { started, release } = holdMyPartsWrite(host);
    const importing = session.importMyParts(await otherPartFile());
    await started;
    const saving = session.saveToMyParts('tone');
    const quitting = session.finishMyParts().then(() => {
      session.saveNow();
      return records.flush();
    });
    release();
    await quitting;

    expect((await importing).ok).toBe(true);
    expect((await saving).ok).toBe(true);
    const reopened = makeSession(await hostRecords(host, RECORD_PREFIX));
    expect(reopened.restore()).toBe(true);
    expect(
      Object.values(reopened.myParts.value.parts)
        .map(p => p.name)
        .sort(),
    ).toEqual(['Filter', 'Tone']);
    expect(reopened.myPartStatus('tone')).toMatchObject({
      entry: { name: 'Tone' },
      version: 1,
      changedHere: false,
    });
  });

  it('keeps a later import without carrying over a rejected save', async () => {
    const { session, host } = await hosted();
    const file = await otherPartFile();
    const write = host.write;
    let rejectSave = true;
    host.write = async (key, value) => {
      if (key === MY_PARTS_KEY && rejectSave) {
        rejectSave = false;
        throw new Error('No space');
      }
      await write(key, value);
    };
    const saving = session.saveToMyParts('tone');
    const importing = session.importMyParts(file);
    expect(await saving).toMatchObject({ ok: false });
    expect(await importing).toMatchObject({ ok: true, message: 'My parts: added 1.' });
    expect(Object.values(session.myParts.value.parts).map(part => part.name)).toEqual(['Filter']);
    expect(session.doc.value.parts.tone!.from).toBeUndefined();
    const reopened = makeSession(await hostRecords(host, RECORD_PREFIX));
    expect(reopened.myParts.value).toEqual(session.myParts.value);
  });

  it('shows each record warning once while visible and allows the next failure after expiry', async () => {
    vi.useFakeTimers();
    try {
      const { session, records, host } = await hosted();
      host.write = async () => {
        throw new Error('No space');
      };
      const parts = await session.saveToMyParts('tone');
      await session.importMyParts(await otherPartFile());
      expect(session.toasts.value.map(t => t.text)).toEqual([parts.message]);
      const work = 'den-kit could not save your changes; export the work to keep it.';
      for (let i = 0; i < 4; i++) {
        session.commit([{ op: 'setName', name: `Edit ${i}` }]);
        session.saveNow();
        expect(await records.kept(AUTOSAVE_KEY)).toBe(false);
      }
      expect(session.toasts.value.map(t => t.text)).toEqual([parts.message, work]);
      await vi.advanceTimersByTimeAsync(5000);
      expect(session.toasts.value).toEqual([]);
      session.saveNow();
      expect(await records.kept(AUTOSAVE_KEY)).toBe(false);
      expect(session.toasts.value.map(t => t.text)).toEqual([work]);
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
});
