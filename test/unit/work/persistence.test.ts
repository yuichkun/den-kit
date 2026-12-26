import { describe, expect, it, onTestFinished } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import {
  documentHash,
  makeSaveRecord,
  parseDocument,
  readSaveRecord,
  serializeDocument,
} from '../../../src/work/persistence.ts';
import { applyIntents } from '../../../src/work/ops.ts';
import { WORK_LIMITS, sha256 } from '../../../src/work/files.ts';
import { STARTERS, starter } from '../../../src/work/starters.ts';
import { commit, History } from '../../../src/work/history.ts';
import { emptyDocument } from '../../../src/work/schema.ts';
import { LIMITS, stackOrder } from '../../../src/work/ui.ts';
import { panelWidgets } from '../../../src/screen/build.ts';
import { useModuleLimit } from '../../helpers/module-limit.ts';

describe('reading the plugin stack', () => {
  const panel = { x: 10, y: 10, w: 80, h: 80 };
  const work = {
    ...emptyDocument('Overlap'),
    nodes: {
      scope: { type: 'ui.scope', panel },
      unplaced: { type: 'ui.toggle' },
      knob: { type: 'ui.knob', panel },
      oscillator: { type: 'den.oscillator', panel },
    },
    ui: {},
  };

  it('records overlapping controls in patch order when the file has no layer list', () => {
    const read = parseDocument(work, catalog, 'import');
    if (!read.ok) throw new Error(read.error);
    expect(read.report).toEqual([]);
    expect(read.doc.ui.order).toEqual(['scope', 'knob']);
  });

  it.each([
    { saved: ['knob', 'label'], expected: ['knob', 'label', 'scope'] },
    { saved: ['knob', 'label', 'scope'], expected: ['knob', 'label', 'scope'] },
  ])(
    'preserves the saved layers $saved when reading controls and decorations',
    ({ saved, expected }) => {
      const elements = { label: { kind: 'text', text: 'Level', rect: panel } };
      const read = parseDocument({ ...work, ui: { order: saved, elements } }, catalog);
      if (!read.ok) throw new Error(read.error);
      expect(read.report).toEqual([]);
      expect(read.doc.ui.order).toEqual(expected);
      const reopened = parseDocument(serializeDocument(read.doc), catalog);
      expect(reopened).toEqual(read);
    },
  );

  it.each(['import', 'recover'] as const)(
    'reads plugin elements in file order in %s mode',
    mode => {
      const limit = LIMITS.elements;
      onTestFinished(() => {
        Object.assign(LIMITS, { elements: limit });
      });
      Object.assign(LIMITS, { elements: 2 });

      const label = { kind: 'text', rect: panel, text: 'Level' };
      const elements = { title: label, caption: label, accent: label, legend: label };
      const ui = {
        elements,
        order: ['legend', 'caption', 'accent', 'title', 'knob'],
        groups: { labels: ['title', 'legend', 'caption'] },
      };
      const read = parseDocument({ ...work, ui }, catalog, mode);
      if (!read.ok) throw new Error(read.error);
      expect(Object.keys(read.doc.ui.elements)).toEqual(['title', 'caption']);
      expect(read.doc.ui.order).toEqual(['caption', 'title', 'knob', 'scope']);
      expect(read.doc.ui.groups).toEqual({ labels: ['title', 'caption'] });
      expect(read.report).toEqual([
        {
          severity: 'warning',
          code: 'dropped-element',
          message: '2 elements were left out: a plugin holds at most 2 elements.',
        },
      ]);
      expect(parseDocument(serializeDocument(read.doc), catalog, mode)).toEqual({
        ...read,
        report: [],
      });
    },
  );

  it('restores the lower control behind the upper one after deleting it from a loaded patch', () => {
    const read = parseDocument(work, catalog);
    if (!read.ok) throw new Error(read.error);
    const history = new History();
    const deleted = commit(history, read.doc, [{ op: 'removeNode', id: 'scope' }], catalog);
    if (!deleted.ok) throw deleted.error;
    const restored = history.undo(deleted.doc);
    if (!restored || 'error' in restored) throw new Error('Expected to undo the deletion');
    const placed = panelWidgets(restored.doc, catalog).map(node => node.id);
    expect(stackOrder(restored.doc.ui, placed)).toEqual(['scope', 'knob']);
  });
});

describe('persistence', () => {
  it('keeps the first available number per module type when recovering a module list', () => {
    const nodes = [
      { id: 'knob2', type: 'ui.knob' },
      { id: 'gain', type: 'ui.knob' },
      { id: 'gain', type: 'ui.knob' },
      { id: 'gain', type: 'ui.toggle' },
      { id: 'knob3', type: 'ui.knob' },
      { id: 'gain', type: 'ui.knob' },
    ];
    const read = parseDocument({ ...emptyDocument(), nodes }, catalog);
    if (!read.ok) throw new Error(read.error);
    expect(Object.keys(read.doc.nodes)).toEqual([
      'knob2',
      'gain',
      'knob1',
      'toggle1',
      'knob3',
      'knob4',
    ]);
    expect(read.report.map(i => [i.code, i.node])).toEqual([
      ['renamed-node', 'knob1'],
      ['renamed-node', 'toggle1'],
      ['renamed-node', 'knob4'],
    ]);
  });

  it('reads the first module entries in file order and reports the omitted count once', () => {
    useModuleLimit(2);
    const doc = emptyDocument();
    const nodes = {
      zebra: { type: 'den.oscillator' },
      bell: { type: 'kit.out' },
      alpha: { type: 'kit.value' },
      echo: { type: 'kit.value' },
    };
    const read = parseDocument({ ...doc, nodes }, catalog, 'import');
    if (!read.ok) throw new Error(read.error);
    expect(Object.keys(read.doc.nodes)).toEqual(['zebra', 'bell']);
    expect(read.report).toEqual([
      {
        severity: 'warning',
        code: 'dropped-node',
        message: '2 modules were left out: a work holds at most 2 modules.',
      },
    ]);
    const reopened = parseDocument(serializeDocument(read.doc), catalog, 'import');
    expect(reopened).toEqual({ ...read, report: [] });
  });

  it('applies the module limit to recovered lists and drops cables with omitted endpoints', () => {
    useModuleLimit(2);
    const read = parseDocument(
      {
        ...emptyDocument(),
        nodes: [
          { id: 'osc', type: 'den.oscillator' },
          { id: 'out', type: 'kit.out' },
          { id: 'extra', type: 'kit.value' },
        ],
        edges: [
          { from: { node: 'osc', port: 'out' }, to: { node: 'out', port: 'left' } },
          { from: { node: 'extra', port: 'out' }, to: { node: 'out', port: 'right' } },
        ],
      },
      catalog,
    );
    if (!read.ok) throw new Error(read.error);
    expect(Object.keys(read.doc.nodes)).toEqual(['osc', 'out']);
    expect(Object.values(read.doc.edges).map(e => e.from.node)).toEqual(['osc']);
    expect(read.report.map(i => i.code)).toEqual(['dropped-node', 'dropped-edge']);
    expect(read.report[0]!.message).toBe('1 module was left out: a work holds at most 2 modules.');
  });

  it('export → import is identical for every starter', () => {
    expect(WORK_LIMITS.modules).toBe(1000);
    for (const id of STARTERS) {
      const doc = starter(id, catalog);
      const parsed = parseDocument(serializeDocument(doc), catalog);
      if (!parsed.ok) throw new Error(parsed.error);
      expect(parsed.report).toEqual([]);
      expect(documentHash(parsed.doc)).toBe(documentHash(doc));
    }
  });
  it('refuses non-JSON, wrong schema and newer versions with a reason', () => {
    expect(parseDocument('{nope', catalog)).toMatchObject({
      ok: false,
      error: expect.stringContaining('Not valid JSON'),
      why: 'json',
    });
    expect(parseDocument('[]', catalog)).toMatchObject({ ok: false, why: 'not-a-work' });
    expect(parseDocument(JSON.stringify({ schema: 'other', version: 1 }), catalog)).toMatchObject({
      ok: false,
      error: expect.stringContaining('Not a den-kit patch'),
      why: 'not-a-work',
    });
    expect(
      parseDocument(JSON.stringify({ schema: 'den-kit/patch', version: 9 }), catalog),
    ).toMatchObject({ ok: false, error: expect.stringContaining('newer den-kit'), why: 'newer' });
    expect(parseDocument(JSON.stringify({ schema: 'den-kit/patch' }), catalog)).toMatchObject({
      ok: false,
      why: 'damaged',
    });
  });
  it('repairs and reports unknown blocks, bad ids, bad values and dangling cables', () => {
    const parsed = parseDocument(
      JSON.stringify({
        schema: 'den-kit/patch',
        version: 5,
        name: 'broken',
        nodes: {
          'bad id': {
            type: 'den.oscillator',
            values: { frequency: 'loud', nope: 3 },
            config: { waveform: 'saw', junk: { a: 1 } },
          },
          ghost1: { id: 'ghost1', type: 'den.ghost', values: { depth: 0.25 } },
          f1: { id: 'f1', type: 'den.filter', pos: { x: 'a' } },
          x: 5,
        },
        edges: [
          { from: { node: 'bad id', port: 'out' }, to: { node: 'f1', port: 'input' } },
          { from: { node: 'zzz', port: 'out' }, to: { node: 'f1', port: 'cutoff' } },
          { from: { node: 'f1', port: 'nope' }, to: { node: 'f1', port: 'input' } },
          'junk',
        ],
      }),
      catalog,
    );
    if (!parsed.ok) throw new Error(parsed.error);
    const codes = parsed.report.map(i => i.code);
    expect(codes).toEqual(
      expect.arrayContaining([
        'renamed-node',
        'unknown-type',
        'dropped-value',
        'dropped-config',
        'dropped-edge',
        'dropped-node',
      ]),
    );
    expect(Object.keys(parsed.doc.nodes).sort()).toEqual(['f1', 'ghost1', 'oscillator1']);
    expect(Object.values(parsed.doc.edges)).toEqual([
      { id: 'e1', from: { node: 'oscillator1', port: 'out' }, to: { node: 'f1', port: 'input' } },
    ]);
    expect(parsed.doc.nodes.f1!.pos).toEqual({ x: 0, y: 0 });
    const saved = JSON.parse(serializeDocument(parsed.doc, catalog));
    expect(saved.nodes.ghost1.values).toEqual({ depth: 0.25 });
  });
  it('autosave records detect corruption', () => {
    const record = makeSaveRecord(starter('bass', catalog), 1);
    expect(readSaveRecord(record, catalog).ok).toBe(true);
    expect(
      readSaveRecord({ ...record, text: record.text.replace('Bass', 'Bas') }, catalog),
    ).toMatchObject({ ok: false, error: expect.stringContaining('checksum') });
    expect(readSaveRecord(null, catalog).ok).toBe(false);
  });
  it("the editor's record of a work with 41 MB of text reads back (the work's limits hold its files)", () => {
    const files = Object.fromEntries(
      Array.from({ length: 41 }, (_, i) => [`src/data${i}.ts`, 'x'.repeat(WORK_LIMITS.textBytes)]),
    );
    const doc = applyIntents(
      starter('bass', catalog),
      [{ op: 'setProjectFiles', files }],
      catalog,
    ).doc;
    const read = readSaveRecord(makeSaveRecord(doc, 1), catalog);
    if (!read.ok) throw new Error(read.error);
    expect(read.doc.files).toEqual(doc.files);
  });
  it('an asset reads back with everything it was added with (a picture side, a source at its limits)', async () => {
    const doc = applyIntents(
      starter('bass', catalog),
      [
        {
          op: 'addAsset',
          asset: {
            id: 'assets/knob-strip.png',
            name: 'knob-strip.png',
            mime: 'image/png',
            bytes: 1,
            hash: await sha256(new Uint8Array([1])),
            // A knob's frames one above another: a tall strip.
            width: 150,
            height: WORK_LIMITS.pictureSide,
            source: {
              title: 't'.repeat(WORK_LIMITS.sourceText),
              author: 'a'.repeat(WORK_LIMITS.sourceText),
              license: 'l'.repeat(WORK_LIMITS.sourceText),
              url: `https://example.com/${'u'.repeat(WORK_LIMITS.sourceUrl - 20)}`,
            },
          },
        },
      ],
      catalog,
    ).doc;
    const added = doc.files['assets/knob-strip.png'];
    expect(added).toMatchObject({
      height: WORK_LIMITS.pictureSide,
      source: { license: 'l'.repeat(WORK_LIMITS.sourceText) },
    });
    const saved = readSaveRecord(makeSaveRecord(doc, 1), catalog);
    if (!saved.ok) throw new Error(saved.error);
    expect(saved.doc.files['assets/knob-strip.png']).toEqual(added);
    const exported = parseDocument(serializeDocument(doc), catalog);
    if (!exported.ok) throw new Error(exported.error);
    expect(exported.doc.files['assets/knob-strip.png']).toEqual(added);
  });
});
