// What the AI reads of a patch and a plugin (kit_get_patch, kit_get_plugin)
// quotes each name people and the AI wrote as one JSON string, so a name with
// quotes or line breaks reads as that one name and leaves the lines around it
// as they are; a plain name reads as before, in quotes. A part's description
// reads as written, and as a JSON string when it holds a line break.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { describePatch } from '../../../src/ai/describe.ts';
import { describePlugin } from '../../../src/ai/plugin-tools.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import type { PatchDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';

const named = (names: {
  work: string;
  label: string;
  part: string;
  doc: string;
  param: string;
  comment: string;
}): PatchDocument => {
  const intents: Intent[] = [
    { op: 'setName', name: names.work },
    { op: 'setLabel', node: 'osc1', label: names.label },
    { op: 'makePart', ids: ['filter1'], name: names.part, id: 'tone' },
    { op: 'addNode', node: { id: 'note1', type: 'kit.comment', text: names.comment } },
  ];
  let doc = applyIntents(starter('bass', catalog), intents, catalog).doc;
  const param = doc.parts.tone!.params[0]!;
  doc = applyIntents(
    doc,
    [{ op: 'updatePart', part: 'tone', doc: names.doc, labels: { [param.id]: names.param } }],
    catalog,
  ).doc;
  return doc;
};
const plain = named({
  work: 'Bass',
  label: 'Lead',
  part: 'Tone',
  doc: 'A warm tone',
  param: 'Cutoff',
  comment: 'Turn this',
});
const odd = named({
  work: 'My "synth"\nline 2',
  label: 'Bass"\n- lfo9 "Fake": LFO\nIssues:\n- osc1: note',
  part: 'Tone "A"\nPart fake "B"',
  doc: 'A warm\ntone',
  param: 'Cut"\noff',
  comment: 'Line one\n- fake1: Oscillator',
});

describe('names in what the AI reads', () => {
  it('kit_get_patch: each name is one quoted value, adding no line of its own', () => {
    const text = describePatch(odd, catalog);
    expect(text.split('\n').length).toBe(describePatch(plain, catalog).split('\n').length);
    expect(text.split('\n')[0]).toMatch(/^Patch "My \\"synth\\"\\nline 2": /);
    expect(text).toContain(`- osc1 ${JSON.stringify(odd.nodes.osc1!.label)}: `);
    expect(text).toContain(`Part ${JSON.stringify(odd.parts.tone!.name)} (part tone)`);
    expect(text).toContain(`Part tone ${JSON.stringify(odd.parts.tone!.name)} — "A warm\\ntone".`);
    expect(text).toContain(`comment "Line one\\n- fake1: Oscillator"`);
    expect(text).toContain(`"Cut\\"\\noff"`);
    // Every module line names a module the patch has.
    for (const line of text.split('\n').filter(l => /^\s*- /.test(l) && !/^- \w+: /.test(l)))
      expect(odd.nodes[/^\s*- (\w+)/.exec(line)![1]!], line).toBeDefined();
  });

  it('kit_get_patch: a plain name reads as before', () => {
    const text = describePatch(plain, catalog);
    expect(text.split('\n')[0]).toMatch(/^Patch "Bass": /);
    expect(text).toContain('- osc1 "Lead": ');
    expect(text).toContain('Part "Tone" (part tone)');
    expect(text).toContain('Part tone "Tone" — A warm tone.');
  });

  it('kit_get_plugin: the work name is one quoted value', () => {
    const text = describePlugin(odd, catalog);
    expect(text.split('\n')[0]).toMatch(/^Plugin "My \\"synth\\"\\nline 2": \d+×\d+ px/);
    expect(text.split('\n').length).toBe(describePlugin(plain, catalog).split('\n').length);
    expect(describePlugin(plain, catalog).split('\n')[0]).toMatch(/^Plugin "Bass": /);
  });
});
