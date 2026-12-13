// The plugin screen for the LLM: what kit_get_plugin tells it, the reference by
// topic, and the shorthands kit_apply_ops accepts (addControl, bundled pictures
// by id), which become ordinary intents.
import { assetsOf } from '../../../src/work/ui.ts';
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { starter } from '../../../src/work/starters.ts';
import { parameters } from '../../../src/work/parameters.ts';
import { controlsSource } from '../../../src/workspace/template.ts';
import { applyIntents, OpError, type Intent } from '../../../src/work/ops.ts';
import { History, commit, type Author, type Transaction } from '../../../src/work/history.ts';
import type { PatchDocument } from '../../../src/work/schema.ts';
import {
  describePlugin,
  expandOps,
  handEdits,
  pluginPage,
  screenChanged,
  uiReference,
  UI_TOPICS,
} from '../../../src/ai/plugin-tools.ts';
import { intersects } from '../../../src/screen/edit.ts';
import { findWork } from '../../../src/screen/showcase/index.ts';
import { SHOWCASE_ASSETS } from '../../../src/screen/showcase/assets.ts';

describe('kit_get_plugin', () => {
  it('describes a work: size, look, everything back to front with exact fields, what each control drives', () => {
    const doc = findWork('breath')!.build(catalog);
    const text = describePlugin(doc, catalog);
    expect(text).toContain('760×500 px');
    expect(text).toMatch(/Look tokens: bg #1b1534, fg #ece6f8, accent #b7a6ee/);
    expect(text).toContain('Look background (bottom first): colour #1b1534.');
    expect(text).toContain('Look skins: none (built-in defaults).');
    expect(text).toMatch(
      /"id":"canvas1","rect":\{"x":0,"y":0,"w":760,"h":500\},"name":"The gallery","kind":"canvas"/,
    );
    expect(text).toMatch(
      /"id":"kwarm","control":"knob","label":"Warmth",.*?"value":"520 Hz","range":"200 Hz … 1\.60 kHz \(log\)","drives":\["→ cut1\.hz"\]/,
    );
    expect(text).toContain('whole code: kit_get_plugin {\\"canvas\\":\\"canvas1\\"}');
    expect(text).toContain('Assets in this patch: none.');
    // A look with layers, a picture on top, and skin settings: the layers bottom first, the picture under the look and the assets.
    const pictured = applyIntents(
      doc,
      [
        { op: 'addAsset', asset: SHOWCASE_ASSETS['assets/den-kit/starfield.jpg']! },
        {
          op: 'setLook',
          look: {
            background: [
              { kind: 'color', color: '#101020' },
              {
                kind: 'linear',
                angle: 180,
                stops: [
                  { color: '#000000', at: 0 },
                  { color: '#00000000', at: 1 },
                ],
              },
              { kind: 'image', asset: 'assets/den-kit/starfield.jpg', fit: 'cover' },
            ],
            skins: { slider: { name: 'bar', params: { radius: 3, label: 'top' } } },
          },
        },
        // A meter in front of the gallery, with its own skin.
        {
          op: 'addNode',
          node: {
            id: 'mlevel',
            type: 'ui.meter',
            label: 'Level',
            pos: { x: 0, y: 0 },
            panel: { x: 92, y: 24, w: 6, h: 214 },
            style: {
              skin: { name: 'bar', params: { fill: '#fbf8ff', surface: '#c7bbef', scale: false } },
            },
          },
        },
      ],
      catalog,
    ).doc;
    const withPicture = describePlugin(pictured, catalog);
    expect(withPicture).not.toMatch(/reference picture|underlay/i);
    // Back to front: the gallery (a canvas), then the meter.
    const order = ['"id":"canvas1"', '"id":"mlevel"'].map(s => withPicture.indexOf(s));
    expect(order.every((at, i) => at > 0 && (i === 0 || at > order[i - 1]!))).toBe(true);
    expect(withPicture).toMatch(
      /"id":"mlevel","control":"meter","label":"Level","panel":\{"x":92,"y":24,"w":6,"h":214\},"skin":"bar \(own: fill \\"#fbf8ff\\", surface \\"#c7bbef\\", scale false\)"/,
    );
    expect(withPicture).toMatch(
      /Look background \(bottom first\): colour #101020 \| linear 180° .* \| picture assets\/den-kit\/starfield\.jpg cover/,
    );
    expect(withPicture).toContain('slider bar (look: radius 3, label "top")');
    expect(withPicture).toMatch(
      /Assets in this patch \(1; [^\n]*\):\n assets\/den-kit\/starfield\.jpg \(picture 1600×1067: Night sky/,
    );
    // One part's whole code on request.
    expect(describePlugin(doc, catalog, { canvas: 'canvas1' })).toContain('const AXES');
    expect(() => describePlugin(doc, catalog, { canvas: 'nope' })).toThrow(/Canvases: canvas1/);
  });

  it('names each asset by what it is: picture, font, sound, video, or another file with its type', () => {
    const h = (n: number) => `sha256-${String(n).repeat(64)}`;
    const base = starter('bass', catalog);
    const doc: PatchDocument = {
      ...base,
      files: {
        ...base.files,
        'assets/photo.png': { hash: h(1), bytes: 10, type: 'image/png', width: 4, height: 3 },
        'assets/face.woff2': { hash: h(2), bytes: 10, type: 'font/woff2' },
        'assets/loop.wav': { hash: h(3), bytes: 10, type: 'audio/wav' },
        'assets/clip.mp4': { hash: h(4), bytes: 10, type: 'video/mp4' },
        'assets/table.bin': { hash: h(5), bytes: 10, type: 'application/octet-stream' },
        'assets/scene.glb': { hash: h(6), bytes: 10, type: 'model/gltf-binary' },
      },
    };
    const text = describePlugin(doc, catalog);
    expect(text).toContain('assets/photo.png (picture 4×3)');
    expect(text).toContain('assets/face.woff2 (font)');
    expect(text).toContain('assets/loop.wav (sound)');
    expect(text).toContain('assets/clip.mp4 (video)');
    expect(text).toContain('assets/table.bin (file, application/octet-stream)');
    expect(text).toContain('assets/scene.glb (file, model/gltf-binary)');
    // All the work keeps of an asset, as the line counts it as read: its contents and its whole credit too.
    const credited = applyIntents(
      doc,
      [
        {
          op: 'updateAsset',
          id: 'assets/loop.wav',
          set: {
            source: {
              title: 'Loop',
              author: 'Someone',
              url: 'https://example.com/loop',
              license: 'CC0',
            },
          },
        },
      ],
      catalog,
    ).doc;
    expect(describePlugin(credited, catalog)).toContain(
      `assets/loop.wav (sound: Loop) {"mime": "audio/wav", "bytes": 10, "hash": "${h(3)}", "source": {"title": "Loop", "author": "Someone", "url": "https://example.com/loop", "license": "CC0"}}`,
    );
  });

  it('reports a plugin without a design brief and marks missing origins as read', () => {
    const doc = starter('bass', catalog);
    for (const project of [false, true]) {
      const page = pluginPage(doc, catalog, { project });
      expect(page.text.includes('No screen project yet')).toBe(project);
      expect(page.text).not.toMatch(/design brief|setBrief/i);
      expect(page.covers('ui/network')).toBe(true);
      expect(page.covers('ui/underlay')).toBe(false);
    }
  });

  it('a plain patch: nothing on the plugin yet, theme tokens, controls kept off the plugin listed', () => {
    let doc = starter('bass', catalog);
    expect(describePlugin(doc, catalog)).toContain('(nothing yet)');
    expect(describePlugin(doc, catalog)).toContain('accent #ff9c1a (theme)');
    doc = applyIntents(
      doc,
      [
        {
          op: 'addNode',
          node: {
            id: 'kq',
            type: 'ui.knob',
            label: 'Q',
            config: { min: 0.5, max: 8, scale: 'linear', unit: '' },
            values: { value: 1 },
          },
        },
        {
          op: 'connect',
          from: { node: 'kq', port: 'out' },
          to: { node: 'filter1', port: 'resonance' },
        },
      ],
      catalog,
    ).doc;
    expect(describePlugin(doc, catalog)).toMatch(
      /not on the plugin[^\n]*:\n \{"id":"kq".*"drives":\["→ filter1\.resonance"\]/,
    );
    expect(describePlugin(doc, catalog, { problems: ['text1 is hard to read'] })).toContain(
      ' - text1 is hard to read',
    );
  });
});

it('tracks generated control definitions for code parts regardless of patch order', () => {
  const patch = applyIntents(
    starter('bass', catalog),
    [
      { op: 'addNode', node: { type: 'ui.slider', id: 'level' } },
      { op: 'addNode', node: { type: 'ui.toggle', id: 'active' } },
    ],
    catalog,
  ).doc;
  const range: Intent = { op: 'setConfig', node: 'level', key: 'max', value: 10 };
  expect(screenChanged(patch, applyIntents(patch, [range], catalog).doc, catalog)).toBe(false);
  const doc = applyIntents(
    patch,
    [
      {
        op: 'addElement',
        element: { kind: 'code', part: 'meter', rect: { x: 0, y: 0, w: 100, h: 100 } },
      },
    ],
    catalog,
  ).doc;
  const source = (work: PatchDocument) => controlsSource(parameters(work, catalog));
  const edits: Intent[] = [
    range,
    { op: 'setValue', node: 'level', port: 'value', value: 0.5 },
    { op: 'removeNode', id: 'active' },
    { op: 'addNode', node: { type: 'ui.xy', id: 'pad' } },
  ];
  for (const next of [
    { ...doc, nodes: Object.fromEntries(Object.entries(doc.nodes).reverse()) },
    ...edits.map(edit => applyIntents(doc, [edit], catalog).doc),
  ])
    expect(screenChanged(doc, next, catalog)).toBe(source(doc) !== source(next));
});

describe('kit_ui_reference', () => {
  it('has every topic, and skins narrow to one control kind', () => {
    for (const topic of UI_TOPICS) expect(uiReference(topic).length).toBeGreaterThan(200);
    expect(uiReference(undefined)).toContain('Topics');
    const knobs = uiReference('skins', 'knob');
    expect(knobs).toContain('chicken');
    expect(knobs).not.toContain('footswitch');
    expect(uiReference('skins')).toContain('footswitch');
    expect(uiReference('canvas')).toMatch(/f\.setNorm\(id, 0\.\.1\)/);
    expect(uiReference('pictures')).toMatch(
      /assets\/den-kit\/wood\.jpg: Warm mid-brown wood grain/,
    );
    expect(uiReference('fonts')).toContain('orbitron');
    const code = uiReference('code');
    expect(code).toContain("await kit.assets.list({ type: 'audio' })");
    expect(code).toContain('kit.assets.onChange(refresh)');
    expect(code).toContain('kit.asset(entry.path)');
    expect(code).toContain('src/kit/runtime.ts');
  });
});

describe('kit_apply_ops shorthands', () => {
  it('addControl: a knob wired to the input, with its range and unit, in free space; two in a row do not overlap', () => {
    const doc = starter('bass', catalog);
    const { intents, origin } = expandOps(doc, catalog, [
      { op: 'addControl', for: { node: 'filter1', port: 'resonance' }, label: 'Res' },
      { op: 'addControl', for: { node: 'aenv1', port: 'release' } },
      { op: 'addControl', for: { node: 'aenv1', port: 'gate' } },
    ]);
    expect(origin).toEqual([0, 0, 1, 1, 2, 2]);
    const after = applyIntents(doc, intents, catalog).doc;
    const k1 = after.nodes.knob1!,
      k2 = after.nodes.knob2!,
      t1 = after.nodes.toggle1!;
    expect([k1.type, k1.label, k1.config.min, k1.config.max]).toEqual([
      'ui.knob',
      'Res',
      catalog.input(doc.nodes.filter1!, 'resonance')!.min,
      catalog.input(doc.nodes.filter1!, 'resonance')!.max,
    ]);
    expect(k1.values.value).toBeCloseTo(0.707);
    expect(k1.config.initial).toBeCloseTo(0.707);
    expect(k2.config.unit).toBe('s');
    expect(t1.type).toBe('ui.toggle');
    expect(
      Object.values(after.edges).some(
        e => e.from.node === 'knob1' && e.to.node === 'filter1' && e.to.port === 'resonance',
      ),
    ).toBe(true);
    expect(intersects(k1.panel!, k2.panel!)).toBe(false);
    expect(intersects(k2.panel!, t1.panel!)).toBe(false);
    expect(k2.pos).not.toEqual(t1.pos);
    expect(k1.panel!.x).toBeGreaterThanOrEqual(16);
  });

  it('can publish an input for the plugin without adding a cable', () => {
    const doc = starter('bass', catalog);
    const target = { node: 'filter1', port: 'resonance' };
    const { intents } = expandOps(doc, catalog, [{ op: 'addControl', for: target, publish: true }]);
    const after = applyIntents(doc, intents, catalog).doc;
    expect(after.nodes.knob1?.binding).toEqual(target);
    expect(after.edges).toEqual(doc.edges);
  });

  it('addControl refuses what cannot work, saying what to do', () => {
    const doc = starter('bass', catalog);
    const fail = (op: Record<string, unknown>) => {
      try {
        expandOps(doc, catalog, [{ op: 'setName', name: 'x' }, op]);
      } catch (e) {
        return e as OpError;
      }
      return null;
    };
    expect(fail({ op: 'addControl', for: { node: 'filter1', port: 'nope' } })?.message).toMatch(
      /no input "nope"\. Inputs: input, cutoff, resonance/,
    );
    expect(fail({ op: 'addControl', for: { node: 'filter1', port: 'nope' } })?.index).toBe(1);
    expect(fail({ op: 'addControl', for: { node: 'filter1', port: 'input' } })?.message).toMatch(
      /audio input/,
    );
    expect(
      fail({ op: 'addControl', for: { node: 'aenv1', port: 'gate' }, type: 'ui.knob' })?.message,
    ).toMatch(/on\/off: use ui\.toggle/);
    expect(fail({ op: 'addControl', for: { node: 'ghost', port: 'x' } })?.hint).toMatch(
      /"op":"addControl","for"/,
    );
  });

  it('bundled pictures by id: added to the patch once, before the edit that uses them', () => {
    const doc = starter('bass', catalog);
    const { intents, origin } = expandOps(doc, catalog, [
      {
        op: 'setLook',
        look: { background: [{ kind: 'image', asset: 'assets/den-kit/wood.jpg', fit: 'cover' }] },
      },
      { op: 'addAsset', asset: { id: 'assets/den-kit/brass.jpg' } },
      {
        op: 'addElement',
        element: {
          kind: 'image',
          asset: 'assets/den-kit/wood.jpg',
          fit: 'cover',
          rect: { x: 0, y: 0, w: 10, h: 10 },
        },
      },
    ]);
    expect(intents.map(i => i.op)).toEqual(['addAsset', 'setLook', 'addAsset', 'addElement']);
    expect(origin).toEqual([0, 0, 1, 2]);
    const after = applyIntents(doc, intents, catalog).doc;
    expect(Object.keys(assetsOf(after.files)).sort()).toEqual([
      'assets/den-kit/brass.jpg',
      'assets/den-kit/wood.jpg',
    ]);
    expect(assetsOf(after.files)['assets/den-kit/wood.jpg']!.url).toBe('/showcase/wood.jpg');
    // Already in the patch: nothing added again.
    expect(
      expandOps(after, catalog, [
        {
          op: 'setLook',
          look: { background: [{ kind: 'image', asset: 'assets/den-kit/wood.jpg', fit: 'tile' }] },
        },
      ]).intents.map(i => i.op),
    ).toEqual(['setLook']);
  });
});

describe('hand edits, ready looks, pictures', () => {
  it("hand edits: what the person changed on the screen since the patch was loaded (not the AI's, not before the load)", () => {
    const doc0 = findWork('breath')!.build(catalog);
    const tx = (
      author: Transaction['author'],
      intents: Intent[],
      doc: PatchDocument,
      extra: Partial<Transaction> = {},
    ) => {
      const r = applyIntents(doc, intents, catalog);
      return {
        doc: r.doc,
        tx: {
          id: 'tx',
          author,
          label: 'x',
          ops: r.ops,
          at: 0,
          baseRevision: 0,
          ...extra,
        } as Transaction,
      };
    };
    const a = tx(
      { kind: 'human' },
      [{ op: 'setLook', look: { tokens: { accent: '#ff0000' } } }],
      doc0,
      { replaced: true },
    );
    const b = tx(
      { kind: 'human' },
      [
        { op: 'setRect', id: 'kbpm', rect: { x: 40, y: 418, w: 150, h: 38 } },
        { op: 'setLook', look: { tokens: { fg: '#ffffff' } } },
      ],
      a.doc,
    );
    const c = tx(
      { kind: 'ai-llm', take: 't1' },
      [{ op: 'updateElement', id: 'canvas1', set: { name: 'The gallery II' } }],
      b.doc,
    );
    const d = tx(
      { kind: 'human' },
      [
        {
          op: 'addElement',
          element: { id: 'memo1', kind: 'text', text: 'hi', rect: { x: 10, y: 10, w: 50, h: 20 } },
        },
        { op: 'setPanelSize', width: 820, height: 540 },
      ],
      c.doc,
    );
    expect(handEdits([a.tx, b.tx, c.tx, d.tx], d.doc, catalog)).toEqual([
      'kbpm (place)',
      'the look (fg token)',
      'memo1 (added it)',
      'the plugin (size)',
    ]);
    expect(describePlugin(d.doc, catalog, { handEdits: ['kbpm (place)'] })).toContain(
      "Changed by the person's own hand (keep these unless the request is about them): kbpm (place).",
    );
  });

  it('what an undone request left because the person changed it is not told as added by hand', () => {
    const history = new History();
    let doc = starter('bass', catalog);
    const edit = (intents: Intent[], author: Author, group?: string) => {
      const r = commit(history, doc, intents, catalog, { author, group });
      if (!r.ok) throw r.error;
      doc = r.doc;
    };
    const ai: Author = { kind: 'ai-llm', take: 'rq1' };
    // The AI adds a text, the person moves it, the AI goes on; then the person undoes the request.
    edit(
      [
        {
          op: 'addElement',
          element: { id: 'memo1', kind: 'text', text: 'Hi', rect: { x: 10, y: 10, w: 80, h: 20 } },
        },
      ],
      ai,
      'rq1',
    );
    edit([{ op: 'setRect', id: 'memo1', rect: { x: 200, y: 40, w: 80, h: 20 } }], {
      kind: 'human',
    });
    edit([{ op: 'setLook', look: { tokens: { bg: '#101828' } } }], ai, 'rq1');
    expect(doc.ui.look.tokens.bg).toBe('#101828');
    const undone = history.undo(doc);
    if (!undone || !('doc' in undone)) throw new Error('the request was not undone');
    doc = undone.doc;
    // The text stays, as the person moved it: their own change is its place, not that it is there.
    expect(doc.ui.elements.memo1).toBeDefined();
    expect(doc.ui.look.tokens.bg).toBeUndefined();
    expect(handEdits(history.entries(), doc, catalog)).toEqual(['memo1 (place)']);
  });

  it("wearLook puts a showcase work's look on; the reference lists the looks", () => {
    const doc = starter('bass', catalog);
    const { intents } = expandOps(doc, catalog, [{ op: 'wearLook', work: 'lofi' }]);
    const after = applyIntents(doc, intents, catalog).doc;
    expect(after.ui.look.tokens).toEqual(findWork('lofi')!.build(catalog).ui.look.tokens);
    expect(() => expandOps(doc, catalog, [{ op: 'wearLook', work: 'nope' }])).toThrow(
      /No look "nope"/,
    );
    expect(uiReference('looks', undefined, catalog)).toMatch(/lofi: Low Res — .* Colours: bg #/);
  });

  it('palette: the main colours of a picture, largest first', async () => {
    const { palette } = await import('../../../src/screen/picture.ts');
    const data = new Uint8ClampedArray(100 * 4);
    for (let i = 0; i < 100; i++) data.set(i < 70 ? [200, 40, 40, 255] : [20, 20, 160, 255], i * 4);
    const p = palette(data, 2);
    expect(p).toEqual([
      { color: '#c82828', share: 0.7 },
      { color: '#1414a0', share: 0.3 },
    ]);
    expect(palette(new Uint8ClampedArray(16))).toEqual([]);
  });
});
