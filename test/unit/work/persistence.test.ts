import { describe, expect, it } from 'vite-plus/test';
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

describe('persistence', () => {
  it('export → import is identical for every starter', () => {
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
    });
    expect(parseDocument('[]', catalog)).toMatchObject({ ok: false });
    expect(parseDocument(JSON.stringify({ schema: 'other', version: 1 }), catalog)).toMatchObject({
      ok: false,
      error: expect.stringContaining('Not a den-kit patch'),
    });
    expect(
      parseDocument(JSON.stringify({ schema: 'den-kit/patch', version: 9 }), catalog),
    ).toMatchObject({ ok: false, error: expect.stringContaining('newer den-kit') });
    expect(parseDocument(JSON.stringify({ schema: 'den-kit/patch' }), catalog)).toMatchObject({
      ok: false,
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
          ghost1: { id: 'ghost1', type: 'den.ghost' },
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
