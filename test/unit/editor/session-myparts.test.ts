// My parts in the session: saved to the browser's storage, so another patch
// (or another tab) can place them; saved again after an undo, a part is still
// the one My part; a newer version is offered with what changes and lands as
// one undo step; files carry them; a full storage says so and loses nothing in
// the patch.
import { describe, expect, it } from 'vite-plus/test';
import { KitSession, MY_PARTS_KEY, type StorageLike } from '../../../src/editor/session.ts';
import { starter } from '../../../src/work/starters.ts';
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
  session.replace(starter('bass', catalog), 'Bass', false);
  return session;
}
/** A session whose bass has its oscillator and filter as part Tone. */
function withTone(storage = memoryStorage()) {
  const session = makeSession(storage);
  const r = session.commit([{ op: 'makePart', ids: ['osc1', 'filter1'], name: 'Tone' }]);
  if (!r.ok) throw r.error;
  return { session, storage, use: r.created[0]! };
}

/** The id of the one My part in `session`. */
const mine = (session: KitSession) => Object.keys(session.myParts.value.parts)[0]!;

describe('My parts in the session', () => {
  it('saved in one patch, placed in another (and another tab sees it); placing the same version again adds a use', () => {
    const { session, storage } = withTone();
    const saved = session.saveToMyParts('tone');
    expect(saved).toMatchObject({
      ok: true,
      message: expect.stringMatching(/Saved “Tone” to My parts/),
    });
    const id = mine(session);
    expect(session.doc.value.parts.tone!.from).toMatchObject({ id, version: 1 });
    expect(session.saveToMyParts('tone').message).toMatch(/already in My parts \(v1\)/);
    // Another tab, another patch.
    const other = makeSession(storage);
    other.replace(starter('pad', catalog), 'Pad', false);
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
    session.saveToMyParts('tone');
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
    expect(session.saveToMyParts('tone').message).toMatch(/as v2/);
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
    a.saveToMyParts('tone');
    const b = makeSession(memoryStorage());
    b.importMyParts(await a.exportMyParts());
    b.placeMyPart(mine(b));
    const def = Object.values(b.doc.value.parts)[0]!;
    const inner = Object.values(b.doc.value.nodes).find(
      n => n.inside === def.id && n.type === 'den.oscillator',
    )!;
    b.commit([{ op: 'setConfig', node: inner.id, key: 'waveform', value: 'sine' }]);
    expect(b.saveToMyParts(def.id).message).toMatch(/as v2/);
    a.commit([
      { op: 'addNode', node: { id: 'lfo9', type: 'den.lfo', inside: 'tone' } },
      { op: 'addParam', part: 'tone', node: 'lfo9', port: 'rate', label: 'Rate' },
    ]);
    expect(a.saveToMyParts('tone').message).toMatch(/as v2/);
    // B's v2 comes to A as v3; B's work, opened at A, came from it and is not behind.
    expect(a.importMyParts(await b.exportMyParts()).ok).toBe(true);
    expect(a.myParts.value.parts[mine(a)]!.versions.map(v => v.version)).toEqual([1, 2, 3]);
    a.replace(b.doc.value, 'Theirs', false);
    expect(a.myPartStatus(def.id)).toMatchObject({
      entry: { id: mine(a) },
      version: 3,
      newer: null,
      changedHere: false,
    });
    expect(a.saveToMyParts(def.id)).toEqual({
      ok: true,
      message: '“Tone” is already in My parts (v3).',
    });
    expect(Object.keys(a.myParts.value.parts)).toHaveLength(1);
  });
  it('saved, undone and saved again: still one My part, which the part records again', () => {
    const { session } = withTone();
    session.saveToMyParts('tone');
    const id = mine(session);
    session.undo();
    expect(session.doc.value.parts.tone!.from).toBeUndefined();
    expect(session.saveToMyParts('tone')).toEqual({
      ok: true,
      message: '“Tone” is already in My parts (v1).',
    });
    expect(Object.keys(session.myParts.value.parts)).toEqual([id]);
    expect(session.doc.value.parts.tone!.from).toMatchObject({ id, version: 1 });
    expect(session.myPartStatus('tone')).toMatchObject({ version: 1, changedHere: false });
    expect(session.myPartStatus('tone').entry?.id).toBe(id);
    // Recorded and unchanged: saving changes nothing.
    const doc = session.doc.value;
    expect(session.saveToMyParts('tone').message).toBe('“Tone” is already in My parts (v1).');
    expect(session.doc.value).toBe(doc);
  });
  it('files carry My parts; a broken file is refused; removing takes one out', async () => {
    const { session } = withTone();
    session.saveToMyParts('tone');
    const text = await session.exportMyParts();
    const fresh = makeSession(memoryStorage());
    expect(fresh.importMyParts(text)).toMatchObject({ ok: true, message: 'My parts: added 1.' });
    expect(fresh.importMyParts(text)).toMatchObject({
      ok: true,
      message: 'Nothing new in that file.',
    });
    expect(fresh.importMyParts('not json')).toMatchObject({
      ok: false,
      message: expect.stringMatching(/Not valid JSON/),
    });
    const id = mine(fresh);
    expect(id).toBe(mine(session));
    expect(fresh.removeFromMyParts(id)).toBe(true);
    expect(fresh.myParts.value.parts).toEqual({});
    expect(fresh.removeFromMyParts(id)).toBe(false);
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
    a.saveToMyParts(defId);
    b.saveToMyParts(defId);
    expect(mine(a)).not.toBe(mine(b));
    const own = b.myParts.value.parts[mine(b)]!;
    // A's file in B's My parts: one more part, and nothing newer for B's own.
    expect(b.importMyParts(await a.exportMyParts())).toMatchObject({
      ok: true,
      message: 'My parts: added 1.',
    });
    expect(Object.keys(b.myParts.value.parts).sort()).toEqual([mine(a), own.id].sort());
    expect(b.myParts.value.parts[own.id]).toEqual(own);
    expect(b.myPartStatus(defId)).toMatchObject({ entry: own, newer: null, changedHere: false });
    expect(b.updateFromMyParts(defId).ok).toBe(false);
  });
  it('a part whose record names a My part with other contents is not taken as that part; saving it makes its own', () => {
    // My parts written with an id made from the name alone: two people's "Tone" share the id.
    const stored = (change: boolean) => {
      const storage = memoryStorage();
      const session = makeSession(storage);
      if (change)
        session.commit([{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' }]);
      session.commit([{ op: 'makePart', ids: ['osc1', 'filter1'], name: 'Tone' }]);
      session.saveToMyParts('tone');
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
    const theirs = stored(false),
      here = stored(true);
    // My own work still belongs to my "tone".
    const b = makeSession(here.storage);
    b.replace(here.work, 'Mine', false);
    expect(b.myPartStatus('tone')).toMatchObject({ entry: { id: 'tone' }, changedHere: false });
    // Their work, opened here: its Tone is not mine.
    b.replace(theirs.work, 'Theirs', false);
    expect(b.myPartStatus('tone')).toMatchObject({ entry: null, newer: null, changedHere: false });
    const before = b.myParts.value.parts.tone;
    expect(b.saveToMyParts('tone')).toEqual({ ok: true, message: 'Saved “Tone” to My parts.' });
    expect(b.myParts.value.parts.tone).toEqual(before);
    expect(Object.keys(b.myParts.value.parts)).toHaveLength(2);
    expect(b.myPartStatus('tone').entry?.id).toBe(b.doc.value.parts.tone!.from!.id);
    expect(b.doc.value.parts.tone!.from!.id).not.toBe('tone');
  });
  it('a full storage says so; the patch is untouched', () => {
    const { session, storage } = withTone();
    storage.full = true;
    const before = session.doc.value;
    const r = session.saveToMyParts('tone');
    expect(r).toEqual({
      ok: false,
      message: expect.stringMatching(/^My parts could not be saved: there is no space left/),
    });
    expect(r.message).not.toMatch(/browser/i);
    expect(session.doc.value).toBe(before);
    expect(session.myParts.value.parts).toEqual({});
    expect(session.toasts.value.some(t => /no space left/.test(t.text))).toBe(true);
  });
  it('a corrupted My parts record starts empty instead of failing', () => {
    const storage = memoryStorage();
    storage.data.set(MY_PARTS_KEY, '{ broken');
    const session = makeSession(storage);
    expect(session.myParts.value.parts).toEqual({});
  });
});
