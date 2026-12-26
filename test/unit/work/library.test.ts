// My parts: a part saved outside any one patch, placed in another patch (its
// definition comes in, ids made free), saved again as a new version, offered as
// an update with what changes shown first (the uses keep their values), and
// carried in files. Broken bundles and files are refused or repaired with a
// reason, never half-placed.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { generate } from '../../../src/sound/codegen.ts';
import {
  bundleHash,
  checkBundle,
  describeDiff,
  diffBundles,
  emptyLibrary,
  extractBundle,
  KEEP_VERSIONS,
  latest,
  LIBRARY_SCHEMA,
  mergeLibrary,
  libraryAssets,
  parseLibrary,
  placedUnchanged,
  removeFromLibrary,
  saveToLibrary,
  sourceEntry,
  serializeLibrary,
  type Library,
  type PartBundle,
} from '../../../src/work/library.ts';
import {
  applyIntents,
  applyResolvedOps,
  invertAll,
  OpError,
  type Intent,
  type ResolvedOp,
} from '../../../src/work/ops.ts';
import { WORK_LIMITS, totalBytes } from '../../../src/work/files.ts';
import { documentHash, parseDocument, serializeDocument } from '../../../src/work/persistence.ts';
import { clone, emptyDocument, type PatchDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';
import { validate } from '../../../src/work/validate.ts';
import { workAssetUses } from '../../../src/work/asset-uses.ts';

const apply = (doc: PatchDocument, ...intents: Intent[]) => applyIntents(doc, intents, catalog);
const failure = (fn: () => unknown): OpError => {
  try {
    fn();
  } catch (error) {
    if (error instanceof OpError) return error;
    throw error;
  }
  throw new Error('expected an OpError');
};
const same = (a: PatchDocument, b: PatchDocument) =>
  expect({ ...a, revision: 0 }).toEqual({ ...b, revision: 0 });
function undoes(before: PatchDocument, r: { doc: PatchDocument; ops: ResolvedOp[] }) {
  same(applyResolvedOps(r.doc, invertAll(r.ops)), before);
}

/** The bass with its oscillator and filter made into part Tone (use tone1), the filter's cutoff an input and its resonance a parameter. */
const toned = () =>
  apply(starter('bass', catalog), { op: 'makePart', ids: ['osc1', 'filter1'], name: 'Tone' }).doc;
/** Tone with a part Inner (the filter) inside it. */
const nested = () => apply(toned(), { op: 'makePart', ids: ['filter1'], name: 'Inner' }).doc;
/** Save part `id` of `doc` into `lib`, and record it in the patch (as the session does). */
function save(lib: Library, doc: PatchDocument, id: string, now = 1) {
  const r = saveToLibrary(lib, doc, id, now);
  return {
    ...r,
    doc: r.unchanged ? doc : apply(doc, { op: 'updatePart', part: id, from: r.from }).doc,
  };
}
/** The My part called `name` (its id is made when it is first saved). */
const mine = (lib: Library, name = 'Tone') => Object.values(lib.parts).find(p => p.name === name)!;
/** A patch with just Out, to place things in. */
const blank = () =>
  apply(emptyDocument('blank'), { op: 'addNode', node: { id: 'out1', type: 'kit.out' } }).doc;
const place = (
  doc: PatchDocument,
  lib: Library,
  id: string,
  extra: Partial<Extract<Intent, { op: 'importPart' }>> = {},
) => {
  const v = latest(lib.parts[id]!);
  return apply(doc, {
    op: 'importPart',
    bundle: v.bundle,
    from: { id, version: v.version, hash: bundleHash(v.bundle) },
    ...extra,
  });
};

const KICK2 = `sha256-${'5'.repeat(64)}`,
  KICK3 = `sha256-${'6'.repeat(64)}`;
/** `doc` with other contents (`hash`, and `bytes`) at the asset `path`. */
const withContents = (doc: PatchDocument, path: string, hash: string, bytes?: number) => ({
  ...doc,
  files: {
    ...doc.files,
    [path]: { ...doc.files[path]!, hash, ...(bytes ? { bytes } : {}) } as never,
  },
});

/** A work whose part Kit plays assets/kick.wav (its contents `kick`) in a sampler and reads assets/table.bin in a codebox. */
function kitWork(kick = `sha256-${'1'.repeat(64)}`) {
  const asset = (id: string, mime: string, hash: string): Intent => ({
    op: 'addAsset',
    asset: { id, name: id.slice(7), mime, bytes: 4, hash },
  });
  const code = [
    "import { defineSubgraph, f32, i32, type Node } from '@unworklet/core';",
    "import { bytes } from '@den-kit/assets';",
    'export default defineSubgraph(() => {',
    "  const table = bytes('assets/table.bin');",
    "  return { tick: (i: { in: Node<'f32'> }) => ({ out: i.in.add(f32(table.at(i32(0)))) }) };",
    '});',
  ].join('\n');
  const doc = apply(
    blank(),
    asset('assets/kick.wav', 'audio/wav', kick),
    asset('assets/table.bin', 'application/octet-stream', `sha256-${'2'.repeat(64)}`),
    {
      op: 'addNode',
      node: { id: 'sampler1', type: 'den.samplePlayer', config: { sound: 'assets/kick.wav' } },
    },
    { op: 'addNode', node: { id: 'box1', type: 'kit.codebox' } },
    { op: 'setCode', node: 'box1', code },
  ).doc;
  return apply(doc, { op: 'makePart', ids: ['sampler1', 'box1'], name: 'Kit' }).doc;
}

describe('a bundle: a part and what it needs', () => {
  it("carries the assets its sound reads, as well as its faces'; placed elsewhere, they come with it", () => {
    const doc = kitWork();
    expect(Object.keys(extractBundle(doc, 'kit').assets ?? {})).toEqual([
      'assets/kick.wav',
      'assets/table.bin',
    ]);
    const kept = save(emptyLibrary(), doc, 'kit');
    const placed = place(blank(), kept.library, kept.entry.id).doc;
    expect(placed.files['assets/kick.wav']).toMatchObject({ hash: `sha256-${'1'.repeat(64)}` });
    expect(placed.files['assets/table.bin']).toBeTruthy();
  });

  it('follows renamed files in nested parts through undo, save and placement in another work', () => {
    const doc = apply(kitWork(), { op: 'makePart', ids: ['box1', 'sampler1'], name: 'Beats' }).doc;
    const renamed = apply(
      doc,
      { op: 'updateAsset', id: 'assets/kick.wav', set: { name: 'Kick 2' } },
      { op: 'updateAsset', id: 'assets/table.bin', set: { name: 'wave' } },
    );
    undoes(doc, renamed);
    const kick = 'assets/Kick 2.wav';
    const table = 'assets/wave.bin';
    const reopened = parseDocument(serializeDocument(renamed.doc), catalog);
    if (!reopened.ok) throw new Error(reopened.error);
    const saved = save(emptyLibrary(), reopened.doc, 'kit');
    const placed = place(blank(), saved.library, saved.entry.id).doc;
    expect(Object.keys(placed.files).sort()).toEqual([kick, table]);
    expect(placed.nodes.sampler1?.config.sound).toBe(kick);
    expect(placed.nodes.box1?.code).toContain("bytes('assets/wave.bin')");
    const uses = workAssetUses(placed);
    expect(uses.get(kick)).toEqual(["sampler1's sound"]);
    expect(uses.get(table)).toEqual(["box1's code"]);
    for (const id of [kick, table])
      expect(failure(() => apply(placed, { op: 'removeAsset', id })).code).toBe('asset-in-use');
  });

  it('keeps a saved Sampler without a release setting at zero without changing its part hash', () => {
    const doc = kitWork();
    delete doc.nodes.sampler1!.config.releaseMs;
    const kept = save(emptyLibrary(), doc, 'kit');
    const hash = bundleHash(latest(kept.entry).bundle);
    const placed = place(blank(), kept.library, kept.entry.id).doc;
    const sampler = placed.nodes.sampler1!;
    expect(catalog.config(sampler).releaseMs).toBe(0);
    expect(sampler.config).not.toHaveProperty('releaseMs');
    expect(bundleHash(extractBundle(placed, 'kit'))).toBe(hash);
  });

  it("other contents at an asset's path are another version", () => {
    const doc = kitWork();
    const saved = save(emptyLibrary(), doc, 'kit');
    const again = saveToLibrary(
      saved.library,
      withContents(saved.doc, 'assets/kick.wav', KICK2),
      'kit',
      2,
    );
    expect(again.unchanged).toBe(false);
    expect(again.version).toBe(2);
  });

  it('carries the definition, the parts inside it, their nodes and cables; its hash ignores ids and places', () => {
    const doc = nested();
    const b = extractBundle(doc, 'tone');
    expect(b.part.id).toBe('tone');
    expect(Object.keys(b.parts)).toEqual(['inner']);
    expect(Object.keys(b.nodes).sort()).toEqual(
      Object.values(doc.nodes)
        .filter(n => n.inside === 'tone' || n.inside === 'inner')
        .map(n => n.id)
        .sort(),
    );
    expect(Object.values(b.nodes).every(n => n.iface === undefined)).toBe(true);
    expect(Object.values(b.edges).every(e => b.nodes[e.from.node] && b.nodes[e.to.node])).toBe(
      true,
    );
    expect(checkBundle(b, catalog)).toEqual(b);
    // Moving the whole part or renaming its nodes is not a change; turning a knob inside is.
    const moved = clone(b);
    for (const n of Object.values(moved.nodes)) n.pos = { x: n.pos.x + 100, y: n.pos.y + 50 };
    expect(bundleHash(moved)).toBe(bundleHash(b));
    const turned = clone(b);
    Object.values(turned.nodes).find(n => n.type === 'den.oscillator')!.config.waveform = 'sine';
    expect(bundleHash(turned)).not.toBe(bundleHash(b));
  });
  it('a broken bundle is refused with the reason', () => {
    const b = extractBundle(nested(), 'tone');
    const broken = (fn: (x: PartBundle & Record<string, unknown>) => void) => {
      const x = clone(b) as PartBundle & Record<string, unknown>;
      fn(x);
      return checkBundle(x, catalog);
    };
    expect(checkBundle(null, catalog)).toMatch(/\{part, parts, nodes, edges\}/);
    expect(
      broken(x => {
        x.part.id = 'Bad id';
      }),
    ).toMatch(/bad id/);
    expect(
      broken(x => {
        Object.values(x.nodes)[0]!.type = 'den.nope';
      }),
    ).toMatch(/does not know/);
    expect(
      broken(x => {
        Object.values(x.nodes)[0]!.inside = 'elsewhere';
      }),
    ).toMatch(/not inside one of the bundle's parts/);
    expect(
      broken(x => {
        const e = Object.values(x.edges)[0]!;
        e.to.node = 'ghost';
      }),
    ).toMatch(/joins a node the bundle does not carry/);
    expect(
      broken(x => {
        x.nodes.knob9 = {
          id: 'knob9',
          type: 'ui.knob',
          pos: { x: 0, y: 0 },
          config: {},
          values: {},
          inside: 'tone',
        };
      }),
    ).toMatch(/cannot be inside a part/);
    expect(
      broken(x => {
        x.part.inputs[0]!.node = Object.values(x.nodes).find(n => n.type === 'den.oscillator')!.id;
      }),
    ).toMatch(/not one of its Part input nodes/);
    // A part inside itself.
    expect(
      broken(x => {
        const use = Object.values(x.nodes).find(n => n.type === 'kit.part')!;
        x.nodes.loop9 = { ...clone(use), id: 'loop9', inside: 'inner', part: 'inner' };
      }),
    ).toMatch(/used inside itself/);
  });
});

describe('saving, placing and updating', () => {
  it('saving makes a My part (v1) and records it on the part; saving again unchanged makes nothing new; changed, a new version', () => {
    const r = save(emptyLibrary(), toned(), 'tone');
    expect(r.unchanged).toBe(false);
    expect(r.entry).toMatchObject({ id: expect.stringMatching(/^tone[0-9a-z]{8}$/), name: 'Tone' });
    expect(r.version).toBe(1);
    expect(r.doc.parts.tone!.from).toEqual({
      id: r.entry.id,
      version: 1,
      hash: expect.any(String),
    });
    const again = save(r.library, r.doc, 'tone', 2);
    expect(again.unchanged).toBe(true);
    expect(again.library).toBe(r.library);
    const changed = apply(again.doc, {
      op: 'setConfig',
      node: 'osc1',
      key: 'waveform',
      value: 'sine',
    }).doc;
    const v2 = save(again.library, changed, 'tone', 3);
    expect(v2.version).toBe(2);
    expect(mine(v2.library).versions.map(v => v.version)).toEqual([1, 2]);
    expect(v2.doc.parts.tone!.from!.version).toBe(2);
    // A part saved from another patch with the same name gets its own id.
    const other = save(
      v2.library,
      apply(starter('bass', catalog), { op: 'makePart', ids: ['osc1'], name: 'Tone' }).doc,
      'tone',
    );
    expect(other.entry.id).not.toBe(r.entry.id);
    expect(other.entry.id).toMatch(/^tone[0-9a-z]{8}$/);
    // So does the same part saved to someone else's My parts, or here again once the first is removed.
    expect(save(emptyLibrary(), toned(), 'tone').entry.id).not.toBe(r.entry.id);
    expect(Object.keys(other.library.parts).sort()).toEqual([r.entry.id, other.entry.id].sort());
  });
  it('a part that no longer records its My part (an undo took it away) is the My part whose newest version it is, under the same name', () => {
    const r = save(emptyLibrary(), toned(), 'tone');
    const unrecorded = toned();
    const again = saveToLibrary(r.library, unrecorded, 'tone', 2);
    expect(again.unchanged).toBe(true);
    expect(again.library).toBe(r.library);
    expect(again.entry.id).toBe(r.entry.id);
    expect(again.from).toEqual(r.from);
    // Under another name, it is another My part.
    const renamed = apply(unrecorded, { op: 'updatePart', part: 'tone', name: 'Lead' }).doc;
    const lead = saveToLibrary(r.library, renamed, 'tone');
    expect(lead.entry.id).toMatch(/^lead[0-9a-z]{8}$/);
    expect(Object.keys(lead.library.parts).sort()).toEqual([r.entry.id, lead.entry.id].sort());
  });
  it('placed in another patch, the part comes in whole (ids made free) and sounds; placing it again adds a use', () => {
    const lib = save(emptyLibrary(), nested(), 'tone').library;
    // The other patch already has a part "tone" and nodes "osc1" / "filter1".
    const busy = toned();
    const r = place(busy, lib, mine(lib).id, { pos: { x: 100, y: 900 } });
    expect(r.created).toHaveLength(1);
    const use = r.doc.nodes[r.created[0]!]!;
    expect(use.part).not.toBe('tone');
    const def = r.doc.parts[use.part!]!;
    expect(def.from).toMatchObject({ id: mine(lib).id, version: 1 });
    expect(def.name).toBe('Tone');
    expect(Object.keys(r.doc.parts).sort()).toEqual(['inner', 'tone', def.id].sort());
    expect(use.pos).toEqual({ x: 100, y: 900 });
    expect(validate(r.doc, catalog).issues.filter(i => i.severity === 'error')).toEqual([]);
    // The placed copy is the saved one, whatever its ids are now.
    expect(bundleHash(extractBundle(r.doc, def.id))).toBe(bundleHash(latest(mine(lib)).bundle));
    undoes(busy, r);
    // Into an empty patch it keeps its own ids, and a use wired to Out plays.
    const plain = place(blank(), lib, mine(lib).id);
    expect(Object.keys(plain.doc.parts).sort()).toEqual(['inner', 'tone']);
    const wired = apply(plain.doc, {
      op: 'connect',
      from: { node: plain.created[0]!, port: 'out' },
      to: { node: 'out1', port: 'left' },
    }).doc;
    expect(generate(wired, catalog).source).not.toBe('');
  });
  it("a newer version is offered with what changes; updating keeps each use's values where the knob stays, drops what went, and undoes exactly", () => {
    const first = save(emptyLibrary(), toned(), 'tone');
    // Elsewhere: the part is placed twice, one use with its own resonance.
    let elsewhere = place(blank(), first.library, mine(first.library).id).doc;
    const use1 = Object.values(elsewhere.nodes).find(n => n.type === 'kit.part')!.id;
    elsewhere = apply(
      elsewhere,
      {
        op: 'addNode',
        node: { id: 'second1', type: 'kit.part', part: elsewhere.nodes[use1]!.part! },
      },
      { op: 'setValue', node: use1, port: 'resonance', value: 3 },
    ).doc;
    // Back home: v2 adds a parameter (the oscillator's waveform cannot be one; add the filter's drive? use an LFO rate) and drops the cutoff input.
    let home = apply(
      first.doc,
      { op: 'addNode', node: { id: 'lfo9', type: 'den.lfo', inside: 'tone' } },
      { op: 'addParam', part: 'tone', node: 'lfo9', port: 'rate', id: 'rate', label: 'Rate' },
    ).doc;
    const cutoffIn = home.parts.tone!.inputs.find(p => p.id === 'cutoff')!.node;
    home = apply(home, { op: 'removeNode', id: cutoffIn }).doc;
    const v2 = save(first.library, home, 'tone', 5);
    expect(v2.version).toBe(2);
    const defId = elsewhere.nodes[use1]!.part!;
    const before = extractBundle(elsewhere, defId);
    const diff = diffBundles(before, latest(mine(v2.library)).bundle);
    expect(diff.params).toEqual({ added: ['Rate'], removed: [] });
    expect(diff.inputs.removed).toEqual(['cutoff']);
    expect(describeDiff(diff)).toMatch(
      /adds the knob “Rate”; removes the input “cutoff” \(their cables go\)/,
    );
    const v = latest(mine(v2.library));
    const r = apply(elsewhere, {
      op: 'replacePart',
      part: defId,
      bundle: v.bundle,
      from: { id: mine(v2.library).id, version: 2, hash: bundleHash(v.bundle) },
    });
    const doc = r.doc;
    expect(doc.parts[defId]!.from!.version).toBe(2);
    expect(doc.nodes[use1]!.values).toMatchObject({ resonance: 3, rate: expect.any(Number) });
    expect(doc.nodes.second1!.values.resonance).toBe(0.707);
    expect(catalog.inputs(doc.nodes[use1]!).some(p => p.id === 'cutoff')).toBe(false);
    expect(bundleHash(extractBundle(doc, defId))).toBe(bundleHash(v.bundle));
    expect(validate(doc, catalog).issues.filter(i => i.severity === 'error')).toEqual([]);
    undoes(elsewhere, r);
  });
  it("updating to other contents at an asset's path replaces the file only the earlier version used, and undoes exactly", () => {
    const home = save(emptyLibrary(), kitWork(), 'kit');
    const placed = place(blank(), home.library, home.entry.id).doc;
    const defId = Object.values(placed.nodes).find(n => n.type === 'kit.part')!.part!;
    const v2 = save(home.library, withContents(home.doc, 'assets/kick.wav', KICK2), 'kit', 2);
    const v = latest(v2.entry);
    const update: Intent = {
      op: 'replacePart',
      part: defId,
      bundle: v.bundle,
      from: { id: 'kit', version: v.version, hash: bundleHash(v.bundle) },
    };
    const r = apply(placed, update);
    expect(r.doc.files['assets/kick.wav']).toMatchObject({ hash: KICK2 });
    expect(bundleHash(extractBundle(r.doc, defId))).toBe(bundleHash(v.bundle));
    undoes(placed, r);
    // Something else plays the earlier file too, and would change with it: the update is refused.
    const shared = apply(placed, {
      op: 'addNode',
      node: { id: 'sampler9', type: 'den.samplePlayer', config: { sound: 'assets/kick.wav' } },
    }).doc;
    const refused = failure(() => apply(shared, update));
    expect(refused.code).toBe('duplicate-id');
    expect(refused.message).toMatch(/sampler9's sound/);
    // A file at that path the earlier version does not use is the work's own: it stays.
    const own = apply(
      placed,
      { op: 'updateAsset', id: 'assets/kick.wav', set: { name: 'kick-old.wav' } },
      {
        op: 'addAsset',
        asset: {
          id: 'assets/kick.wav',
          name: 'kick.wav',
          mime: 'audio/wav',
          bytes: 4,
          hash: KICK3,
        },
      },
    ).doc;
    expect(failure(() => apply(own, update)).code).toBe('duplicate-id');
  });

  it('placing or updating a part refuses what would take the work over its limits', () => {
    const home = save(emptyLibrary(), kitWork(), 'kit');
    /** `doc` with four files of 100 MB and one that brings its files to `total` bytes. */
    const filled = (doc: PatchDocument, total: number) =>
      apply(
        doc,
        ...['a', 'b', 'c', 'd', 'e'].map((c, i): Intent => ({
          op: 'addAsset',
          asset: {
            id: `assets/big-${c}.bin`,
            name: `big-${c}.bin`,
            mime: 'application/octet-stream',
            bytes:
              i < 4
                ? WORK_LIMITS.fileBytes
                : total - totalBytes(doc.files) - 4 * WORK_LIMITS.fileBytes,
            hash: `sha256-${c.repeat(64)}`,
          },
        })),
      ).doc;
    // The part's two assets (8 bytes) would take a work one byte over, and one file over.
    expect(
      failure(() => place(filled(blank(), WORK_LIMITS.workBytes - 7), home.library, home.entry.id))
        .code,
    ).toBe('too-large');
    const many = apply(blank(), {
      op: 'setProjectFiles',
      files: Object.fromEntries(
        Array.from({ length: WORK_LIMITS.files - 1 }, (_, i) => [`src/f${i}.ts`, 'x']),
      ),
    }).doc;
    expect(failure(() => place(many, home.library, home.entry.id)).code).toBe('too-large');
    // A newer version whose file is a byte larger than the one it replaces, in a full work.
    const placed = place(blank(), home.library, home.entry.id).doc;
    const defId = Object.values(placed.nodes).find(n => n.type === 'kit.part')!.part!;
    const v2 = save(home.library, withContents(home.doc, 'assets/kick.wav', KICK2, 5), 'kit', 2);
    expect(
      failure(() =>
        apply(filled(placed, WORK_LIMITS.workBytes), {
          op: 'replacePart',
          part: defId,
          bundle: latest(v2.entry).bundle,
        }),
      ).code,
    ).toBe('too-large');
  });
  it('placing or updating refuses a broken bundle and leaves the patch as it was', () => {
    const lib = save(emptyLibrary(), toned(), 'tone').library;
    const bundle = clone(latest(mine(lib)).bundle);
    Object.values(bundle.nodes)[0]!.type = 'den.nope';
    expect(failure(() => apply(blank(), { op: 'importPart', bundle })).code).toBe('bad-bundle');
    expect(failure(() => apply(toned(), { op: 'replacePart', part: 'tone', bundle })).code).toBe(
      'bad-bundle',
    );
    expect(
      failure(() =>
        apply(toned(), { op: 'replacePart', part: 'nope', bundle: latest(mine(lib)).bundle }),
      ).code,
    ).toBe('unknown-part');
    expect(
      failure(() =>
        apply(blank(), {
          op: 'importPart',
          bundle: latest(mine(lib)).bundle,
          inside: 'nope',
        }),
      ).code,
    ).toBe('unknown-part');
    expect(
      failure(() =>
        apply(blank(), { op: 'importPart', bundle: latest(mine(lib)).bundle, node: 'out1' }),
      ).code,
    ).toBe('duplicate-id');
    expect(
      failure(() =>
        apply(toned(), { op: 'updatePart', part: 'tone', from: { id: '', version: 0 } }),
      ).code,
    ).toBe('bad-value');
  });
  it('ids can be pinned (the AI lands what it tried); a pinned id that is taken is refused', () => {
    const lib = save(emptyLibrary(), toned(), 'tone').library;
    const bundle = latest(mine(lib)).bundle;
    const r = apply(blank(), {
      op: 'importPart',
      bundle,
      ids: { parts: { tone: 'myTone' }, nodes: { osc1: 'oscA' } },
      node: 'tone9',
    });
    expect(r.doc.parts.myTone).toBeDefined();
    expect(r.doc.nodes.oscA!.inside).toBe('myTone');
    expect(r.created).toEqual(['tone9']);
    expect(
      failure(() => apply(blank(), { op: 'importPart', bundle, ids: { nodes: { osc1: 'out1' } } }))
        .code,
    ).toBe('duplicate-id');
  });
  it('a saved part survives the patch file round trip with where it came from', () => {
    const r = save(emptyLibrary(), toned(), 'tone');
    const back = parseDocument(serializeDocument(r.doc), catalog);
    if (!back.ok) throw new Error(back.error);
    expect(back.doc.parts.tone!.from).toEqual(r.doc.parts.tone!.from);
    expect(documentHash(back.doc)).toBe(documentHash(r.doc));
  });
});

describe('My parts files', () => {
  it('packs the same sound once across versions, names and parts, including a selection', () => {
    const first = save(emptyLibrary(), kitWork(KICK2), 'kit');
    const renamed = apply(first.doc, {
      op: 'updateAsset',
      id: 'assets/kick.wav',
      set: { name: 'Beat' },
    }).doc;
    const next = save(first.library, renamed, 'kit', 2);
    const other = save(next.library, kitWork(KICK2), 'kit', 3);
    const assetData = { [KICK2]: 'data:audio/wav;base64,AAAA' };
    for (const ids of [undefined, [other.entry.id]]) {
      const text = serializeLibrary(other.library, ids, { assetData });
      expect(text.match(/"data":/g)).toHaveLength(1);
      const read = parseLibrary(text, catalog);
      if (!read.ok) throw new Error(read.error);
      expect(read.report).toEqual([]);
      expect(read.assetData).toEqual(assetData);
      expect(read.library).toEqual(
        ids ? { parts: { [other.entry.id]: other.entry } } : other.library,
      );
    }
    expect(serializeLibrary(other.library)).not.toContain('base64');
  });

  it('puts shared bytes on the file with the matching media type', () => {
    const contents = `sha256-${'2'.repeat(64)}`;
    const { library } = save(emptyLibrary(), kitWork(contents), 'kit');
    const assetData = { [contents]: 'data:application/octet-stream;base64,AAAA' };
    const text = serializeLibrary(library, undefined, { assetData });
    const read = parseLibrary(text, catalog);
    if (!read.ok) throw new Error(read.error);
    expect(read.report).toEqual([]);
    expect(read.assetData).toEqual(assetData);
    expect(read.library).toEqual(library);
  });

  it('keeps a shared file when the part carrying its data has an unreadable id', () => {
    const first = save(emptyLibrary(), kitWork(KICK2), 'kit');
    const second = save(first.library, kitWork(KICK3), 'kit');
    const assetData = { [`sha256-${'2'.repeat(64)}`]: 'data:application/octet-stream;base64,AAAA' };
    const raw = JSON.parse(serializeLibrary(second.library, undefined, { assetData }));
    raw.parts['Bad id'] = raw.parts[first.entry.id];
    delete raw.parts[first.entry.id];
    const read = parseLibrary(raw, catalog);
    if (!read.ok) throw new Error(read.error);
    expect(read.report.map(i => i.code)).toEqual(['dropped-my-part']);
    expect(Object.keys(read.library.parts)).toEqual([second.entry.id]);
    expect(read.assetData).toEqual(assetData);
  });

  it('keeps shared data from a skipped version only if another version needs it', () => {
    const first = save(emptyLibrary(), kitWork(KICK2), 'kit');
    const second = save(first.library, withContents(first.doc, 'assets/kick.wav', KICK3), 'kit', 2);
    const table = `sha256-${'2'.repeat(64)}`;
    const shared = 'data:application/octet-stream;base64,AAAA';
    const assetData = { [table]: shared, [KICK2]: 'data:audio/wav;base64,BBBB' };
    const raw = JSON.parse(serializeLibrary(second.library, undefined, { assetData }));
    const [old, current] = raw.parts[first.entry.id].versions;
    old.bundle.nodes.sampler1.type = 'unknown';
    expect(current.bundle.assets['assets/table.bin']).not.toHaveProperty('data');
    const read = parseLibrary(raw, catalog);
    if (!read.ok) throw new Error(read.error);
    expect(read.report.map(i => i.code)).toEqual(['dropped-version']);
    expect(read.library.parts[first.entry.id].versions.map(v => v.version)).toEqual([2]);
    expect(read.assetData).toEqual({ [table]: shared });
  });

  it('carry every content their parts use, two at the same path from different works included', () => {
    const one = save(emptyLibrary(), kitWork(`sha256-${'4'.repeat(64)}`), 'kit').library;
    const both = save(one, kitWork(`sha256-${'5'.repeat(64)}`), 'kit').library;
    const kicks = libraryAssets(both).filter(a => a.id === 'assets/kick.wav');
    expect(kicks.map(a => a.hash).sort()).toEqual([
      `sha256-${'4'.repeat(64)}`,
      `sha256-${'5'.repeat(64)}`,
    ]);
    const text = serializeLibrary(both, undefined, {
      assetData: {
        [`sha256-${'4'.repeat(64)}`]: 'data:audio/wav;base64,AAAA',
        [`sha256-${'5'.repeat(64)}`]: 'data:audio/wav;base64,BBBB',
      },
    });
    const read = parseLibrary(text, catalog);
    if (!read.ok) throw new Error(read.error);
    expect(read.assetData).toMatchObject({
      [`sha256-${'4'.repeat(64)}`]: 'data:audio/wav;base64,AAAA',
      [`sha256-${'5'.repeat(64)}`]: 'data:audio/wav;base64,BBBB',
    });
  });

  it('round trip; versions are kept up to the limit, oldest first out', () => {
    let lib = emptyLibrary(),
      doc = toned();
    for (let i = 0; i < KEEP_VERSIONS + 3; i++) {
      doc = apply(
        doc,
        { op: 'setValue', node: 'tone1', port: 'resonance', value: 1 + i * 0.1 },
        { op: 'setConfig', node: 'osc1', key: 'waveform', value: i % 2 ? 'saw' : 'sine' },
      ).doc;
      doc = apply(doc, {
        op: 'setValue',
        node: 'filter1',
        port: 'resonance',
        value: 0.6 + i * 0.1,
      }).doc;
      const r = save(lib, doc, 'tone', i);
      lib = r.library;
      doc = r.doc;
    }
    expect(mine(lib).versions).toHaveLength(KEEP_VERSIONS);
    expect(latest(mine(lib)).version).toBe(KEEP_VERSIONS + 3);
    const text = serializeLibrary(lib);
    expect(JSON.parse(text).schema).toBe(LIBRARY_SCHEMA);
    const back = parseLibrary(text, catalog);
    if (!back.ok) throw new Error(back.error);
    expect(back.report).toEqual([]);
    expect(back.library).toEqual(lib);
  });
  it('broken files are refused; broken parts and versions are dropped with a reason', () => {
    expect(parseLibrary('{', catalog)).toMatchObject({
      ok: false,
      error: expect.stringMatching(/Not valid JSON/),
    });
    expect(parseLibrary({ schema: 'something-else' }, catalog)).toMatchObject({ ok: false });
    expect(parseLibrary({ schema: LIBRARY_SCHEMA, version: 99, parts: {} }, catalog)).toMatchObject(
      { ok: false, error: expect.stringMatching(/version 99/) },
    );
    const lib = save(emptyLibrary(), toned(), 'tone').library;
    const raw = JSON.parse(serializeLibrary(lib));
    const kept = raw.parts[mine(lib).id];
    kept.versions.push({ version: 2, savedAt: 2, bundle: { part: { id: 'tone' } } });
    kept.versions.push({ version: 1, savedAt: 3, bundle: kept.versions[0].bundle });
    raw.parts['Bad id'] = { versions: [] };
    raw.parts.empty = { name: 'Empty', versions: [{ version: 1, bundle: null }] };
    const read = parseLibrary(raw, catalog);
    if (!read.ok) throw new Error(read.error);
    expect(Object.keys(read.library.parts)).toEqual([mine(lib).id]);
    expect(mine(read.library).versions.map(v => v.version)).toEqual([1]);
    expect(read.report.map(i => i.code).sort()).toEqual([
      'dropped-my-part',
      'dropped-my-part',
      'dropped-version',
      'dropped-version',
      'dropped-version',
    ]);
  });
  it('merging a file adds new parts and new versions after the ones here, never the same content twice; removing takes a part out', () => {
    const a = save(emptyLibrary(), toned(), 'tone');
    const changed = apply(a.doc, {
      op: 'setConfig',
      node: 'osc1',
      key: 'waveform',
      value: 'sine',
    }).doc;
    const b = save(a.library, changed, 'tone', 2);
    const otherDoc = apply(starter('pad', catalog), {
      op: 'makePart',
      ids: ['lfo1', 'pdepth1'],
      name: 'Wobble',
    }).doc;
    // The file comes from the same My parts, further on: Tone has a second version, Wobble is new.
    const wobble = save(b.library, otherDoc, 'wobble', 10);
    const incoming = wobble.library;
    const merged = mergeLibrary(a.library, incoming);
    expect(merged.added).toEqual([wobble.entry.id]);
    expect(merged.updated).toEqual([a.entry.id]);
    expect(mine(merged.library).versions.map(v => v.version)).toEqual([1, 2]);
    expect(bundleHash(latest(mine(merged.library)).bundle)).toBe(
      bundleHash(latest(mine(b.library)).bundle),
    );
    expect(mergeLibrary(merged.library, incoming)).toMatchObject({ added: [], updated: [] });
    expect(Object.keys(removeFromLibrary(merged.library, wobble.entry.id).parts)).toEqual([
      a.entry.id,
    ]);
    expect(removeFromLibrary(merged.library, 'nope')).toBe(merged.library);
  });
  it('a file whose part has the id of another part here adds it as its own part, once', () => {
    // Two My parts whose ids are the name alone, as a file may carry them: the same id, other contents.
    const named = (doc: PatchDocument, now: number): Library => {
      const entry = save(emptyLibrary(), doc, 'tone', now).entry;
      return { parts: { tone: { ...entry, id: 'tone' } } };
    };
    const sine = apply(toned(), {
      op: 'setConfig',
      node: 'osc1',
      key: 'waveform',
      value: 'sine',
    }).doc;
    const here = named(toned(), 1),
      theirs = named(sine, 2);
    const merged = mergeLibrary(here, theirs);
    expect(merged.updated).toEqual([]);
    expect(merged.added).toHaveLength(1);
    const other = merged.library.parts[merged.added[0]!]!;
    expect(other).toMatchObject({ name: 'Tone', origin: 'tone' });
    expect(other.id).not.toBe('tone');
    expect(merged.library.parts.tone).toEqual(here.parts.tone);
    expect(bundleHash(latest(other).bundle)).toBe(bundleHash(latest(theirs.parts.tone!).bundle));
    // The same file again adds nothing; a later version of theirs goes to their part, not to the one here.
    expect(mergeLibrary(merged.library, theirs)).toMatchObject({ added: [], updated: [] });
    const square = apply(sine, { op: 'setValue', node: 'filter1', port: 'resonance', value: 2 });
    const later: Library = {
      parts: {
        tone: {
          ...theirs.parts.tone!,
          versions: [
            ...theirs.parts.tone!.versions,
            { version: 2, savedAt: 3, bundle: extractBundle(square.doc, 'tone') },
          ],
        },
      },
    };
    const again = mergeLibrary(merged.library, later);
    expect(again).toMatchObject({ added: [], updated: [other.id] });
    expect(again.library.parts.tone).toEqual(here.parts.tone);
    expect(again.library.parts[other.id]!.versions.map(v => v.version)).toEqual([1, 2]);
    // Where a part came from survives the file round trip.
    const back = parseLibrary(serializeLibrary(again.library), catalog);
    expect(back.ok && back.library.parts[other.id]!.origin).toBe('tone');
  });
  it('a part is taken as coming from a My part only when the contents fit', () => {
    const a = save(emptyLibrary(), toned(), 'tone');
    const from = a.doc.parts.tone!.from!;
    const hash = bundleHash(extractBundle(a.doc, 'tone'));
    expect(sourceEntry(a.library, from, hash)).toEqual({ entry: a.entry, version: 1 });
    // Changed here since: still that part.
    expect(sourceEntry(a.library, from, 'other')).toEqual({ entry: a.entry, version: 1 });
    // Another part under the same id (someone else's, or saved after the first was removed): not that part.
    const sine = apply(toned(), {
      op: 'setConfig',
      node: 'osc1',
      key: 'waveform',
      value: 'sine',
    }).doc;
    const b = save(emptyLibrary(), sine, 'tone');
    const taken: Library = { parts: { [a.entry.id]: { ...b.entry, id: a.entry.id } } };
    expect(sourceEntry(taken, from, hash)).toBeUndefined();
    expect(sourceEntry(taken, from, 'other')).toBeUndefined();
    // Saving it then makes a new My part and leaves the other alone.
    const saved = save(taken, a.doc, 'tone', 5);
    expect(saved.version).toBe(1);
    expect(saved.entry.id).not.toBe(a.entry.id);
    expect(saved.library.parts[a.entry.id]).toEqual(taken.parts[a.entry.id]);
    // Brought in from a file under that id, it is found again.
    const aside: Library = {
      parts: { ...taken.parts, x1: { ...a.entry, id: 'x1', origin: a.entry.id } },
    };
    expect(sourceEntry(aside, from, hash)?.entry.id).toBe('x1');
    // Changed into what the one with its id holds, it is still the one that holds its record's contents.
    expect(sourceEntry(aside, from, bundleHash(extractBundle(sine, 'tone')))?.entry.id).toBe('x1');
    // A record without a hash, or of a version no longer kept, cannot be checked: it stays linked.
    expect(sourceEntry(taken, { id: from.id, version: 1 }, hash)?.entry.id).toBe(a.entry.id);
    const trimmed: Library = {
      parts: {
        [a.entry.id]: { ...a.entry, versions: [{ ...a.entry.versions[0]!, version: 4 }] },
      },
    };
    expect(sourceEntry(trimmed, { ...from, hash: 'gone' }, 'gone')?.entry.id).toBe(a.entry.id);
    // A version newer than any here was never let go of: linked only by its contents, which a file
    // may have brought under another number.
    expect(sourceEntry(trimmed, { ...from, version: 9, hash: 'gone' }, 'gone')).toBeUndefined();
    expect(sourceEntry(trimmed, { ...from, version: 9 }, hash)).toEqual({
      entry: trimmed.parts[a.entry.id],
      version: 4,
    });
    // Brought in under another id, a version no longer kept stays linked too: to the one entry that
    // took the id it records, unless more than one did and the entry with that id is not here.
    const kept: Library = {
      parts: { tone: { ...trimmed.parts[a.entry.id]!, id: 'tone', aliases: [a.entry.id] } },
    };
    const gone = { ...from, hash: 'gone' };
    expect(sourceEntry(kept, gone, 'gone')).toEqual({ entry: kept.parts.tone, version: 1 });
    expect(sourceEntry(kept, { ...gone, version: 9 }, 'gone')).toBeUndefined();
    // So does a record without a hash, of a version that entry has.
    expect(sourceEntry(kept, { id: from.id, version: 4 }, 'changed')).toEqual({
      entry: kept.parts.tone,
      version: 4,
    });
    const twice: Library = { parts: { ...kept.parts, x2: { ...kept.parts.tone!, id: 'x2' } } };
    expect(sourceEntry(twice, gone, 'gone')).toBeUndefined();
    expect(sourceEntry(twice, { id: from.id, version: 4 }, 'changed')).toBeUndefined();
    expect(sourceEntry({ parts: { ...twice.parts, ...trimmed.parts } }, gone, 'gone')).toEqual({
      entry: trimmed.parts[a.entry.id],
      version: 1,
    });
  });
  it('a part that comes under a fresh id again keeps the id it came from before as an alias', () => {
    const step = (value: number) =>
      apply(toned(), { op: 'setValue', node: 'filter1', port: 'resonance', value }).doc;
    const as = (id: string, value: number, origin?: string): Library => {
      const entry = save(emptyLibrary(), step(value), 'tone').entry;
      return { parts: { [id]: { ...entry, id, ...(origin ? { origin } : {}) } } };
    };
    // Here, x and tone are other parts; the file's x came from a tone under a fresh id elsewhere.
    const here: Library = { parts: { ...as('x', 1).parts, ...as('tone', 2).parts } };
    const file = as('x', 3, 'tone');
    const merged = mergeLibrary(here, file);
    expect(merged.added).toHaveLength(1);
    const entry = merged.library.parts[merged.added[0]!]!;
    expect(entry).toMatchObject({ origin: 'x', aliases: ['tone'] });
    // A work placed from that tone still finds it.
    const hash = bundleHash(file.parts.x!.versions[0]!.bundle);
    expect(sourceEntry(merged.library, { id: 'tone', version: 1, hash }, hash)).toEqual({
      entry,
      version: 1,
    });
  });
  it('a part that comes back under a fresh id it took twice goes to the part it names as an alias', () => {
    const a = save(emptyLibrary(), toned(), 'tone', 1);
    const b = save(
      a.library,
      apply(a.doc, { op: 'setValue', node: 'filter1', port: 'resonance', value: 2 }).doc,
      'tone',
      2,
    );
    // Here, tone has version A. It went under fresh ids twice (x, then y), and comes back with A and B.
    const here: Library = { parts: { tone: { ...a.library.parts[a.entry.id]!, id: 'tone' } } };
    const travelled = b.library.parts[a.entry.id]!;
    const file: Library = {
      parts: { y: { ...travelled, id: 'y', origin: 'x', aliases: ['tone'] } },
    };
    const merged = mergeLibrary(here, file);
    expect(merged).toMatchObject({ added: [], updated: ['tone'] });
    const entry = merged.library.parts.tone!;
    expect(entry.versions.map(v => bundleHash(v.bundle))).toEqual([a.from.hash, b.from.hash]);
    expect(entry.aliases).toEqual(['y', 'x']);
    // Works placed from it under either of those ids find B in it.
    for (const id of ['x', 'y'])
      expect(
        sourceEntry(merged.library, { id, version: 2, hash: b.from.hash }, b.from.hash),
      ).toEqual({ entry, version: 2 });
  });
  it('a version a file brought under another number is found by its contents', () => {
    // Two copies of the same My part went apart: v2 is B here and C there.
    const a = save(emptyLibrary(), toned(), 'tone', 1);
    const step = (doc: PatchDocument, value: number) =>
      apply(doc, { op: 'setValue', node: 'filter1', port: 'resonance', value }).doc;
    const here = save(a.library, step(a.doc, 2), 'tone', 2);
    const there = save(a.library, step(a.doc, 3), 'tone', 3);
    const merged = mergeLibrary(here.library, there.library);
    expect(merged.updated).toEqual([a.entry.id]);
    const entry = merged.library.parts[a.entry.id]!;
    expect(entry.versions.map(v => v.version)).toEqual([1, 2, 3]);
    expect(bundleHash(entry.versions[2]!.bundle)).toBe(there.from.hash);
    // Their work records C as v2: it is v3 here, as it was placed or changed since, also when
    // changed into what v2 is here.
    expect(sourceEntry(merged.library, there.from, there.from.hash)).toEqual({ entry, version: 3 });
    expect(sourceEntry(merged.library, there.from, 'changed')).toEqual({ entry, version: 3 });
    expect(sourceEntry(merged.library, there.from, here.from.hash)).toEqual({ entry, version: 3 });
    // Saved here unchanged, it is already in My parts as v3: no new version, no new part.
    const doc = step(a.doc, 3);
    doc.parts.tone = { ...doc.parts.tone!, from: there.from };
    const saved = saveToLibrary(merged.library, doc, 'tone', 4);
    expect(saved).toMatchObject({ unchanged: true, version: 3, entry: { id: a.entry.id } });
  });
  it('a part that went to someone else under a fresh id comes back to the part it came from', () => {
    // Ids made from the name alone, as older files carry them: two people's "tone" share the id.
    const named = (doc: PatchDocument, now: number): Library => {
      const entry = save(emptyLibrary(), doc, 'tone', now).entry;
      return { parts: { tone: { ...entry, id: 'tone' } } };
    };
    const sine = apply(toned(), {
      op: 'setConfig',
      node: 'osc1',
      key: 'waveform',
      value: 'sine',
    }).doc;
    const alice = named(toned(), 1),
      bob = named(sine, 2);
    // Alice's tone at Bob's: another part under a fresh id, which remembers where it came from.
    const atBob = mergeLibrary(bob, alice);
    const id = atBob.added[0]!;
    expect(atBob.library.parts[id]).toMatchObject({ origin: 'tone' });
    // Bob saves a newer version of it and sends his My parts back.
    const square = apply(toned(), { op: 'setValue', node: 'filter1', port: 'resonance', value: 2 });
    const sent: Library = {
      parts: {
        ...atBob.library.parts,
        [id]: {
          ...atBob.library.parts[id]!,
          versions: [
            ...atBob.library.parts[id]!.versions,
            { version: 2, savedAt: 3, bundle: extractBundle(square.doc, 'tone') },
          ],
        },
      },
    };
    const back = mergeLibrary(alice, sent);
    // The newer version goes to Alice's own tone; Bob's own tone is a part of its own.
    expect(back.updated).toEqual(['tone']);
    expect(back.library.parts.tone!.versions.map(v => v.version)).toEqual([1, 2]);
    expect(back.library.parts[id]).toBeUndefined();
    // A work Bob placed from his copy names it by its id there: it belongs to Alice's tone, also
    // after My parts went through a file, and saving it unchanged adds nothing.
    const square2 = { id, version: 2, hash: bundleHash(extractBundle(square.doc, 'tone')) };
    const tone = back.library.parts.tone!;
    expect(sourceEntry(back.library, square2, square2.hash)).toEqual({ entry: tone, version: 2 });
    const read = parseLibrary(serializeLibrary(back.library), catalog);
    if (!read.ok) throw new Error(read.error);
    expect(read.library.parts.tone!.aliases).toEqual([id]);
    expect(sourceEntry(read.library, square2, square2.hash)?.version).toBe(2);
    const placed = square.doc;
    placed.parts.tone = { ...placed.parts.tone!, from: square2 };
    expect(saveToLibrary(back.library, placed, 'tone', 4)).toMatchObject({
      unchanged: true,
      entry: { id: 'tone' },
      version: 2,
    });
    // Placing Alice's tone again in that work adds a use of the part it has.
    expect(placedUnchanged(placed, tone, back.library)?.id).toBe('tone');
    // A file that brings no new version still names his copy for Alice's tone.
    const alias = mergeLibrary(alice, atBob.library);
    expect(alias.updated).toEqual([]);
    expect(alias.library.parts.tone!.aliases).toEqual([id]);
    expect(back.added).toHaveLength(1);
    const bobs = back.library.parts[back.added[0]!]!;
    expect(bobs).toMatchObject({ origin: 'tone' });
    expect(bundleHash(latest(bobs).bundle)).toBe(bundleHash(latest(bob.parts.tone!).bundle));
    expect(mergeLibrary(back.library, sent)).toMatchObject({ added: [], updated: [] });
  });
});
