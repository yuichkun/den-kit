// Names, labels and other text cut to their limits keep whole characters: an
// emoji that does not fit goes as a whole, never half of it (a lone surrogate,
// which shows as a broken character and breaks what encodes the text).
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { parseDocument, serializeDocument } from '../../../src/work/persistence.ts';
import type { PatchDocument } from '../../../src/work/schema.ts';
import { starter } from '../../../src/work/starters.ts';
import { cutText, wholeText } from '../../../src/work/text.ts';

const apply = (doc: PatchDocument, ...intents: Intent[]) => applyIntents(doc, intents, catalog).doc;
const LONE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

describe('cutting text to a limit', () => {
  it('leaves out a character the cut would split, and keeps one that fits', () => {
    expect(cutText(`${'a'.repeat(79)}🎹`, 80)).toBe('a'.repeat(79));
    expect(cutText(`${'a'.repeat(78)}🎹`, 80)).toBe(`${'a'.repeat(78)}🎹`);
    expect(cutText('低音のシンセ', 3)).toBe('低音の');
    expect(cutText('short', 80)).toBe('short');
  });

  it('makes a half character whole text again', () => {
    expect(wholeText('a\ud83cb')).toBe('a�b');
    expect(wholeText('a\udfb9')).toBe('a�');
    expect(wholeText('🎹 低音')).toBe('🎹 低音');
  });
});

describe('names and labels at their limits', () => {
  it('keep whole characters when an emoji falls on the limit', () => {
    const doc = apply(
      starter('bass', catalog),
      { op: 'setName', name: `${'a'.repeat(79)}🎹` },
      { op: 'setLabel', node: 'osc1', label: `${'b'.repeat(79)}👍🏽` },
    );
    expect(doc.name).toBe('a'.repeat(79));
    expect(doc.nodes.osc1!.label).toBe('b'.repeat(79));
  });

  it('keep whole characters in the name a part gets from its modules', () => {
    const doc = apply(
      starter('bass', catalog),
      { op: 'setLabel', node: 'osc1', label: 'Bunyi Gendang Besar 🥁' },
      { op: 'setLabel', node: 'filter1', label: 'Penapis Bunyi Gendang 🥁' },
      { op: 'makePart', ids: ['osc1', 'filter1'] },
    );
    const [part] = Object.values(doc.parts);
    expect(part!.name).toBe('Bunyi Gendang Besar 🥁 + Penapis Bunyi Gendang ');
    expect(part!.name).not.toMatch(LONE);
  });

  it('keep whole characters when a saved work is read', () => {
    const doc = starter('bass', catalog);
    const saved = JSON.parse(serializeDocument(doc));
    saved.name = `${'n'.repeat(79)}🎹`;
    saved.nodes.osc1.label = `${'l'.repeat(79)}🎹`;
    const read = parseDocument(JSON.stringify(saved), catalog);
    if (!read.ok) throw new Error(read.error);
    expect(read.doc.name).toBe('n'.repeat(79));
    expect(read.doc.nodes.osc1!.label).toBe('l'.repeat(79));
  });
});
