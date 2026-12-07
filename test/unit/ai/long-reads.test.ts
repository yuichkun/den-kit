// A big work read by the AI: kit_get_patch and kit_get_plugin fit a few hundred modules
// and a hundred controls in one answer, and a work longer than that goes on in pages, so
// the AI never takes part of the work for all of it.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { starter } from '../../../src/work/starters.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import type { PatchDocument } from '../../../src/work/schema.ts';
import { LlmWorkspace, type WorkspaceDeps } from '../../../src/ai/llm-workspace.ts';
import { MAX_TEXT, page, pageOf } from '../../../src/ai/pages.ts';
import { checkPlugin } from '../../../src/screen/checks.ts';

function workspace(doc: PatchDocument) {
  const deps = {
    catalog,
    images: false,
    read: () => doc,
    land: () => ({ ok: true }),
    compile: async () => ({ ok: true, ms: 1 }),
    render: async () => {
      throw new Error('not used');
    },
    look: async (d: PatchDocument) => ({
      issues: checkPlugin(d, catalog),
      png: null,
      width: 1,
      height: 1,
      ms: 1,
    }),
  } as unknown as WorkspaceDeps;
  return new LlmWorkspace(deps);
}

/** The bass and `n` chains of oscillator → lowpass → gain → add, summed into Out's right side. */
function big(n: number, more: Intent[] = []): PatchDocument {
  const ops: Intent[] = [];
  for (let k = 1; k <= n; k++) {
    const i = 100 + k;
    ops.push(
      { op: 'addNode', node: { id: `osc${i}`, type: 'den.oscillator' } },
      { op: 'addNode', node: { id: `filter${i}`, type: 'den.filter' } },
      { op: 'addNode', node: { id: `gain${i}`, type: 'kit.gain' } },
      { op: 'addNode', node: { id: `add${i}`, type: 'kit.add' } },
      wire(`osc${i}.out`, `filter${i}.input`),
      wire(`filter${i}.out`, `gain${i}.in`),
      wire(`gain${i}.out`, `add${i}.a`),
    );
    if (k > 1) ops.push(wire(`add${i - 1}.out`, `add${i}.b`));
  }
  if (n) ops.push(wire(`add${100 + n}.out`, 'out1.right'));
  return applyIntents(starter('bass', catalog), [...ops, ...more], catalog).doc;
}
function wire(from: string, to: string): Intent {
  const [fn, fp] = from.split('.');
  const [tn, tp] = to.split('.');
  return { op: 'connect', from: { node: fn!, port: fp! }, to: { node: tn!, port: tp! } };
}
/** `n` knobs on a big plugin, each wired to an input of the chains (two per lowpass, one per gain). */
function knobs(n: number): Intent[] {
  const inputs = Array.from({ length: Math.ceil(n / 3) }, (_, k) => [
    `filter${101 + k}.cutoff`,
    `filter${101 + k}.resonance`,
    `gain${101 + k}.gain`,
  ]).flat();
  const ops: Intent[] = [{ op: 'setPanelSize', width: 2000, height: 1200 }];
  for (let k = 0; k < n; k++)
    ops.push(
      {
        op: 'addNode',
        node: {
          id: `knob${100 + k}`,
          type: 'ui.knob',
          label: `Knob ${k + 1}`,
          panel: { x: 10 + (k % 20) * 98, y: 10 + Math.floor(k / 20) * 100, w: 84, h: 96 },
        },
      },
      wire(`knob${100 + k}.out`, inputs[k]!),
    );
  return ops;
}

/** Every page of a read, following the "from" each page gives. */
async function pages(ws: LlmWorkspace, tool: string): Promise<string[]> {
  const texts: string[] = [];
  let from: number | undefined;
  for (let i = 0; i < 20; i++) {
    const r = await ws.call(tool, from === undefined ? {} : { from });
    expect(r.success, r.text).toBe(true);
    expect(r.text.length).toBeLessThanOrEqual(MAX_TEXT);
    texts.push(r.text);
    const next = /Read them with kit_get_\w+ \{"from": (\d+)\}\.$/.exec(r.text);
    if (!next) return texts;
    from = Number(next[1]);
  }
  throw new Error('the pages do not end');
}
const count = (texts: string[], re: RegExp) => texts.join('\n').match(re)?.length ?? 0;

describe('kit_get_patch on a big patch', () => {
  it('fits 212 modules and their 213 cables in one answer, each module on one line', async () => {
    const doc = big(50);
    expect(Object.keys(doc.nodes)).toHaveLength(212);
    const r = await workspace(doc).call('kit_get_patch', {});
    expect(r.text.length).toBeLessThanOrEqual(MAX_TEXT);
    expect(r.text).not.toMatch(/Not shown|cut,/);
    for (const id of Object.keys(doc.nodes)) expect(r.text).toContain(` {"id": "${id}", `);
    for (const e of Object.values(doc.edges))
      expect(r.text).toContain(`${e.from.node}.${e.from.port} -> ${e.to.node}.${e.to.port}`);
    // The summary gave up its room to the lists, down to the counts and the load.
    expect(r.text).toMatch(/^Patch "Bass": 212 nodes, 213 cables\./);
    expect(r.text).toMatch(/Estimated load/);
  });

  it('goes on in pages past that: every cable on the first, every module once, and the call that reads on', async () => {
    const doc = big(100);
    const ws = workspace(doc);
    const texts = await pages(ws, 'kit_get_patch');
    expect(texts.length).toBeGreaterThan(1);
    expect(texts[0]).toMatch(
      /… Not shown \(no room\): \d+ of 412 modules\. Read them with kit_get_patch \{"from": \d+\}\.$/,
    );
    for (const e of Object.values(doc.edges))
      expect(texts[0]).toContain(`${e.from.node}.${e.from.port} -> ${e.to.node}.${e.to.port}`);
    expect(texts[1]).toMatch(
      /^Patch "Bass", continued \(entries \d+–\d+ of \d+\):\nModules \(continued\):\n \{"id": /,
    );
    for (const id of Object.keys(doc.nodes))
      expect(count(texts, new RegExp(` \\{"id": "${id}", `, 'g')), id).toBe(1);
    // A page that is not there says how long the listing is.
    const past = await ws.call('kit_get_patch', { from: 5000 });
    expect(past.success).toBe(false);
    expect(past.text).toMatch(
      /^There is no entry 5000: the patch lists \d+ \(parts, cables, problems, then modules\)\./,
    );
    expect((await ws.call('kit_get_patch', { from: 0 })).success).toBe(false);
  });

  it('lists every part definition, so a summary given up for room loses none: inputs, outputs, parameters with their ranges, face', async () => {
    const parts: Intent[] = [];
    for (let k = 1; k <= 60; k++)
      parts.push({
        op: 'makePart',
        ids: [`osc${100 + k}`, `filter${100 + k}`, `gain${100 + k}`],
        name: `Chain ${k}`,
        id: `chain${k}`,
      });
    parts.push({
      op: 'addParam',
      part: 'chain7',
      node: 'filter107',
      port: 'resonance',
      label: 'Res',
      range: { min: 0.5, max: 4, unit: 'q' },
    });
    parts.push({
      op: 'updatePart',
      part: 'chain7',
      face: {
        width: 220,
        height: 130,
        controls: [
          {
            param: 'resonance',
            type: 'ui.knob',
            rect: { x: 12, y: 28, w: 84, h: 96 },
            label: 'Res',
          },
        ],
        elements: [
          { id: 'title1', kind: 'text', text: 'CHAIN', rect: { x: 12, y: 6, w: 196, h: 20 } },
        ],
      },
    });
    const doc = big(60, parts);
    const texts = await pages(workspace(doc), 'kit_get_patch');
    // The summary gave up its room, part lines and all: the screen's line follows its counts and load.
    expect(texts[0].split('\n')[2]).toMatch(/^The plugin screen/);
    for (const part of Object.values(doc.parts))
      expect(
        count(texts, new RegExp(` \\{"id": "${part.id}", "name": "${part.name}", `, 'g')),
        part.id,
      ).toBe(1);
    expect(texts.join('\n')).toMatch(
      / \{"id": "chain7", "name": "Chain 7", "inputs": \[[^\]]*\], "outputs": \[\{"id": [^\]]*\], "params": \[.*\{"id": "[^"]+", "node": "filter107", "port": "resonance", "label": "Res", "range": \{"min": 0\.5, "max": 4, "unit": "q"\}\}.*"face": \{"width": 220, "height": 130, "controls": \[\{"param": "resonance", /,
    );
  });

  it('keeps a small patch whole, with its summary', async () => {
    const r = await workspace(starter('bass', catalog)).call('kit_get_patch', {});
    expect(r.text).toMatch(/- filter1: Lowpass .* in: input←osc1\.out/);
    expect(r.text).toContain('Cables (13):\n voice1.pitch -> osc1.frequency');
    expect(r.text).toContain('Problems: none.');
    expect(r.text).toMatch(/Modules \(12\):\n \{"id": "voice1", "type": "kit\.voiceIn", /);
  });
});

describe('kit_get_plugin on a big screen', () => {
  it('fits 100 controls in one answer, the skins they wear said once', async () => {
    const doc = big(34, knobs(100));
    const text = (await workspace(doc).call('kit_get_plugin', {})).text;
    expect(text.length).toBeLessThanOrEqual(MAX_TEXT);
    expect(text).not.toMatch(/Not shown|cut,/);
    for (let k = 0; k < 100; k++)
      expect(text).toContain(` {"id":"knob${100 + k}","control":"knob"`);
    expect(text).toContain(
      'On the plugin, back to front (a control with no "skin" of its own wears: knob classic (default)):',
    );
    expect(text).not.toContain('"skin":');
  });

  it('goes on in pages past that, every control once', async () => {
    const doc = big(50, knobs(150));
    const texts = await pages(workspace(doc), 'kit_get_plugin');
    expect(texts.length).toBeGreaterThan(1);
    expect(texts[0]).toMatch(/Read them with kit_get_plugin \{"from": \d+\}\.$/);
    expect(texts[1]).toMatch(
      /^Plugin "Bass", continued \(entries \d+–\d+ of \d+\):\nOn the plugin, back to front/,
    );
    for (let k = 0; k < 150; k++)
      expect(count(texts, new RegExp(` \\{"id":"knob${100 + k}",`, 'g')), `knob${100 + k}`).toBe(1);
  });
});

describe('page', () => {
  const rows = [
    { text: 'Head' },
    { text: 'Things:' },
    ...Array.from({ length: 30 }, (_, i) => ({ text: ` thing ${i + 1}`, list: 'things' })),
    { text: 'Tail' },
  ];
  const options = {
    lists: { things: { noun: 'things', title: 'Things (continued):' } },
    continued: 'Listing, continued',
    call: (n: number) => `read {"from": ${n}}`,
    limit: 160,
  };

  it('shows the lines that are not entries on the first page only, and what is left with the call that reads it', () => {
    const first = page(rows, undefined, options)!;
    expect(first.length).toBeLessThanOrEqual(160);
    expect(first).toMatch(/^Head\nThings:\n thing 1\n/);
    expect(first).toContain('Tail');
    const left =
      /Not shown \(no room\): (\d+) of 30 things\. Read them with read \{"from": (\d+)\}\.$/.exec(
        first,
      )!;
    expect(Number(left[2])).toBe(31 - Number(left[1]));
    const next = page(rows, Number(left[2]), options)!;
    expect(next).toMatch(
      /^Listing, continued \(entries \d+–\d+ of 30\):\nThings \(continued\):\n thing /,
    );
    expect(next).not.toContain('Head');
    expect(page(rows, 31, options)).toBeNull();
    expect(page(rows, 1.5, options)).toBeNull();
  });

  it('sends the reader to a page of its own for a first entry that fits there but not after the other lines', () => {
    const rows = [
      { text: 'H'.repeat(70) },
      { text: 'e'.repeat(30), list: 'things' },
      { text: 'f'.repeat(100), list: 'things' },
    ];
    const first = pageOf(rows, undefined, options)!;
    expect(first.text.length).toBeLessThanOrEqual(160);
    expect(first.lists.things!.shown).toEqual([]);
    expect(first.text).toBe(
      `${'H'.repeat(70)}\n… Not shown (no room): 2 of 2 things. Read them with read {"from": 1}.`,
    );
    const alone = pageOf(rows, 1, options)!;
    expect(alone.text.length).toBeLessThanOrEqual(160);
    expect(alone.lists.things!.shown).toContain(0);
    expect(alone.text).toContain('e'.repeat(30));
    expect(alone.text).not.toContain('H');
  });

  it('moves on even when one entry does not fit', () => {
    const long = [
      { text: 'x'.repeat(500), list: 'things' },
      { text: 'y', list: 'things' },
    ];
    const text = page(long, undefined, options)!;
    expect(text.length).toBeLessThanOrEqual(160);
    expect(text).toMatch(
      /\(cut, 500 chars\)\n… Not shown \(no room\): 1 of 2 things\. Read them with read \{"from": 2\}\.$/,
    );
  });
});
