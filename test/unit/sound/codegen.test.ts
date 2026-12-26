import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { generate, steppedParams } from '../../../src/sound/codegen.ts';
import { inlineCodebox } from '../../../src/sound/codebox.ts';
import { CODEBOX_TEMPLATE } from '../../../src/work/codebox-template.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { emptyDocument, type PatchDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';

const build = (...intents: Intent[]) => applyIntents(emptyDocument('t', 't'), intents, catalog).doc;
const node = (id: string, type: string, extra: object = {}): Intent => ({
  op: 'addNode',
  node: { id, type, ...extra },
});
const wire = (a: string, b: string): Intent => ({
  op: 'connect',
  from: { node: a.split('.')[0]!, port: a.split('.')[1]! },
  to: { node: b.split('.')[0]!, port: b.split('.')[1]! },
});

describe('codegen', () => {
  it('empty and UI-only patches have nothing to compile', () => {
    expect(generate(emptyDocument(), catalog)).toMatchObject({
      source: '',
      issues: [{ code: 'nothing-to-compile' }],
    });
    expect(generate(build(node('k1', 'ui.knob'), node('c1', 'kit.comment')), catalog).source).toBe(
      '',
    );
  });
  it('errors block compilation and are returned', () => {
    const doc = build(
      node('voice1', 'kit.voiceIn'),
      node('osc1', 'den.oscillator'),
      node('out1', 'kit.out'),
      wire('voice1.pitch', 'osc1.frequency'),
      wire('osc1.out', 'out1.left'),
    );
    const g = generate(doc, catalog);
    expect(g.source).toBe('');
    expect(g.issues.some(i => i.code === 'voice-to-global')).toBe(true);
  });
  it('deterministic: insertion order does not change source or hash', () => {
    const a = starter('pad', catalog);
    const shuffled: PatchDocument = {
      ...a,
      nodes: Object.fromEntries(Object.entries(a.nodes).reverse()),
      edges: Object.fromEntries(Object.entries(a.edges).reverse()),
    };
    expect(generate(shuffled, catalog).source).toBe(generate(a, catalog).source);
  });
  it('values, positions and labels do not change the hash; cables and config do', () => {
    const doc = starter('bass', catalog);
    const h = generate(doc, catalog).hash;
    const moved = applyIntents(
      doc,
      [
        { op: 'setValue', node: 'filter1', port: 'resonance', value: 3 },
        { op: 'move', node: 'osc1', pos: { x: 9, y: 9 } },
        { op: 'setLabel', node: 'osc1', label: 'Main' },
      ],
      catalog,
    ).doc;
    expect(generate(moved, catalog).hash).not.toBe('');
    const g2 = generate(moved, catalog);
    expect(g2.values.filter1_resonance).toBe(3);
    expect(g2.hash).toBe(h);
    const rewired = applyIntents(
      doc,
      [{ op: 'setConfig', node: 'osc1', key: 'waveform', value: 'sine' }],
      catalog,
    ).doc;
    expect(generate(rewired, catalog).hash).not.toBe(h);
  });
  it('hostile labels and reserved-word ids cannot break the module', () => {
    const doc = build(
      node('class', 'den.oscillator', { label: "x'); throw 1; //\n*/ `${evil}`" }),
      node('out1', 'kit.out'),
      wire('class.out', 'out1.left'),
    );
    const named = applyIntents(doc, [{ op: 'setName', name: "a\n'); throw 2; //" }], catalog).doc;
    expect(generate(named, catalog).source.split('\n')[0]).toContain('throw 2');
    expect(generate(named, catalog).source).not.toMatch(/\n[^/\n]*throw 2/);
    const g = generate(doc, catalog);
    expect(g.source).toContain('const class$ = blocks.class$.tick(');
    expect(g.source).not.toMatch(/\n[^/\n]*throw 1/);
  });
  it('implicit voice bindings follow createInstrument', () => {
    const g = generate(starter('bass', catalog), catalog);
    expect(g.source).toContain('gate: gate, retrigger: trigger, reset: clear');
    expect(g.source).toMatch(/gat\.write\([^;]*, clear\.or\(trigger\)\);/);
    expect(g.source).toMatch(
      /sig\.write\([^;]*, tuning\.read\(voiceNote\.read\(n\)\.max\(0\)\)\);[\s\S]{0,200}const osc1 = p\.osc1\.tick\(sig\.read\([^)]*\), gat\.read\([^)]*\)\)/,
    );
    expect(g.source).toContain('select(clear, f32(0), osc1)');
  });
  it('mono into stereo: right falls back to left', () => {
    const doc = build(
      node('noise1', 'den.seededNoise'),
      node('delay1', 'den.delayFx'),
      node('out1', 'kit.out'),
      wire('noise1.out', 'delay1.left'),
      wire('delay1.left', 'out1.left'),
      wire('delay1.right', 'out1.right'),
    );
    const g = generate(doc, catalog);
    // noise read by both inputs → materialized once
    expect(g.source).toMatch(/sig\.write\(\d+, noise1\);/);
    expect(g.source).toMatch(/blocks\.delay1\.tick\(sig\.read\(\d+\), sig\.read\(\d+\),/);
  });
  it('shared global signals are materialized before the voice loop reads them', () => {
    const g = generate(starter('pad', catalog), catalog);
    expect(g.source).toMatch(
      /const lfo1 = blocks\.lfo1\.tick\(lfo1_rate\.at\(i\), reset, f32\(0\)\);\n\s+sig\.write\(0, lfo1\);/,
    );
    expect(g.params.map(p => p.name)).toContain('trem1_depth');
    expect(g.values.trem1_depth).toBe(0.08);
    expect(g.voices).toEqual({ node: 'voice1', capacity: 4, mode: 'poly' });
  });
  it('gates and pitch in steps take a new value at once; other values glide', () => {
    const doc = build(
      node('mtof1', 'kit.mtof'),
      node('osc1', 'den.oscillator'),
      node('pm1', 'kit.pitchMod'),
      node('osc2', 'den.oscillator'),
      node('k1', 'ui.knob', { config: { min: 36, max: 84, unit: 'note' } }),
      node('mtof2', 'kit.mtof'),
      node('osc3', 'den.oscillator'),
      node('k2', 'ui.knob'),
      node('gain1', 'kit.gain'),
      node('mix1', 'kit.crossfade'),
      node('verb1', 'den.algorithmicReverb'),
      node('out1', 'kit.out'),
      wire('mtof1.out', 'osc1.frequency'),
      wire('pm1.out', 'osc2.frequency'),
      wire('k1.out', 'mtof2.note'),
      wire('mtof2.out', 'osc3.frequency'),
      wire('osc1.out', 'mix1.a'),
      wire('osc2.out', 'mix1.b'),
      wire('mix1.out', 'gain1.in'),
      wire('k2.out', 'gain1.gain'),
      wire('gain1.out', 'verb1.left'),
      wire('verb1.left', 'out1.left'),
      wire('osc3.out', 'out1.right'),
    );
    const g = generate(doc, catalog);
    expect(g.issues.filter(i => i.severity === 'error')).toEqual([]);
    const stepped = steppedParams(g);
    // A bypass is a gate, a note number and a transposition in semitones are pitch in steps,
    // and a knob that sets a note is one too.
    for (const name of ['verb1_bypass', 'mtof1_note', 'pm1_semitones', 'k1_value'])
      expect(stepped).toContain(name);
    for (const name of ['k2_value', 'mix1_mix', 'verb1_mix']) {
      expect(g.params.map(p => p.name)).toContain(name);
      expect(stepped).not.toContain(name);
    }
  });
  it('maps each inlined codebox to its first generated line for compiler diagnostics', () => {
    const code = (id: string) => `// ${id}\n${CODEBOX_TEMPLATE}`;
    const doc = build(
      node('box1', 'kit.codebox', { code: code('box1') }),
      node('box2', 'kit.codebox', { code: code('box2') }),
      node('out1', 'kit.out'),
      wire('box1.out', 'box2.in'),
      wire('box2.out', 'out1.left'),
    );
    const g = generate(doc, catalog);
    const lines = g.source.split('\n');
    for (const id of ['box1', 'box2']) {
      const start = g.codeboxes[id]! - 1;
      const expected = inlineCodebox(id, code(id)).lines;
      expect(lines.slice(start, start + expected.length)).toEqual(expected);
    }
  });
});

describe('codebox inlining', () => {
  it('keeps multiline imports, aliases and errors on their source lines', () => {
    const code = [
      'import type {',
      "  Node } from '@unworklet/core';",
      'import  {',
      '  f32 as scalar,',
      "}  from  '@unworklet/core';",
      '',
      "import { other } from 'unknown';",
      'export default scalar(1);',
    ];
    const result = inlineCodebox('box1', code.join('\n'));
    expect(result.lines[0]).toBe('const { f32: scalar } = boxCore;');
    expect(result.lines[7]).toBe('const __default = scalar(1);');
    expect(result.issues).toMatchObject([{ code: 'codebox-import', line: 7 }]);
  });
  it('leaves unfinished imports for the compiler without retrying each space', () => {
    const code = 'import'.padEnd(1800) + 'x';
    const started = performance.now();
    const result = inlineCodebox('box1', code);
    expect(performance.now() - started).toBeLessThan(500);
    expect(result.lines[0]).toBe(code);
    expect(result.issues).toMatchObject([{ code: 'codebox-export' }]);
  });
  it('scans long comments and blank lines without changing the rest of the source', () => {
    const comment = '//'.padEnd(32_000) + 'end';
    const code = comment + '\n'.repeat(31_000) + 'export default 1;\n';
    const started = performance.now();
    const result = inlineCodebox('box1', code);
    expect(performance.now() - started).toBeLessThan(500);
    expect(result.issues).toEqual([]);
    expect(result.lines[0]).toBe(comment);
    expect(result.lines[31_000]).toBe('const __default = 1;');
  });
  it('rewrites core imports and the default export, keeping line numbers', () => {
    const code =
      "import { defineSubgraph, f32, type Node } from '@unworklet/core';\nimport type { State } from '@unworklet/core';\nexport default defineSubgraph(() => ({\n  tick(i: { in: Node<'f32'> }) { return { out: i.in.mul(f32(2)) }; },\n}));\n";
    const r = inlineCodebox('box1', code);
    expect(r.issues).toEqual([]);
    expect(r.lines[0]).toBe('const { defineSubgraph, f32 } = boxCore;');
    expect(r.lines[2]).toBe('const __default = defineSubgraph(() => ({');
    expect(r.lines.at(-1)).toBe('return __default;');
    expect(r.lines.length).toBe(code.trimEnd().split('\n').length + 1);
  });
  it('refuses other imports and missing/duplicate default exports', () => {
    expect(
      inlineCodebox('b', "import fs from 'node:fs';\nexport default 1;").issues[0],
    ).toMatchObject({ code: 'codebox-import', line: 1 });
    expect(inlineCodebox('b', "import 'x';\nexport default 1;").issues[0]!.code).toBe(
      'codebox-import',
    );
    expect(inlineCodebox('b', 'const a = 1;').issues[0]!.code).toBe('codebox-export');
    expect(inlineCodebox('b', 'export default 1;\nexport default 2;').issues[0]!.code).toBe(
      'codebox-export',
    );
    expect(
      inlineCodebox(
        'b',
        "import * as uw from '@unworklet/core';\nexport default uw.defineSubgraph(() => ({}));",
      ).lines[0],
    ).toContain('const uw = boxCore;');
  });
});
