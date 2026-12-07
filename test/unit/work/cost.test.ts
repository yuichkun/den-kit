import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { applyIntents, type Intent } from '../../../src/work/ops.ts';
import { emptyDocument } from '../../../src/work/schema.ts';
import { validate } from '../../../src/work/validate.ts';

const wire = (a: string, b: string): Intent => ({
  op: 'connect',
  from: { node: a.split('.')[0]!, port: a.split('.')[1]! },
  to: { node: b.split('.')[0]!, port: b.split('.')[1]! },
});

/** `n` Musical LFOs of one shape, summed into Out. */
function lfos(n: number, waveform?: string) {
  const intents: Intent[] = [{ op: 'addNode', node: { id: 'out1', type: 'kit.out' } }];
  for (let i = 1; i <= n; i++) {
    const config: Record<string, string> = waveform ? { waveform } : {};
    intents.push({ op: 'addNode', node: { id: `lfo${i}`, type: 'den.musicalLfo', config } });
    if (i === 1) continue;
    intents.push(
      { op: 'addNode', node: { id: `add${i}`, type: 'kit.add' } },
      wire(i === 2 ? 'lfo1.value' : `add${i - 1}.out`, `add${i}.a`),
      wire(`lfo${i}.value`, `add${i}.b`),
    );
  }
  intents.push(wire(n === 1 ? 'lfo1.value' : `add${n}.out`, 'out1.left'));
  return validate(applyIntents(emptyDocument('t', 't'), intents, catalog).doc, catalog);
}

describe('Musical LFO cost by shape', () => {
  it('counts the sine shape as far heavier than the other shapes', () => {
    const sine = lfos(1, 'sine');
    for (const waveform of [undefined, 'triangle', 'saw', 'square']) {
      const other = lfos(1, waveform);
      expect(sine.cost.kB).toBeGreaterThan(other.cost.kB * 10);
      expect(sine.cost.cpu).toBeGreaterThan(other.cost.cpu * 10);
    }
  });

  it('warns that a few sine Musical LFOs are heavy, and names them', () => {
    expect(lfos(1, 'sine').issues.map(i => i.code)).not.toContain('heavy');
    const three = lfos(3, 'sine');
    const heavy = three.issues.find(i => i.code === 'heavy');
    expect(heavy).toMatchObject({ severity: 'warning' });
    expect(heavy!.message).toMatch(/Most of it: lfo/);
    expect(lfos(6, 'triangle').issues.map(i => i.code)).not.toContain('heavy');
  });

  it('slows down steeply the more sine Musical LFOs a patch holds', () => {
    const one = lfos(1, 'sine').cost.cpu;
    expect(lfos(2, 'sine').cost.cpu).toBeLessThan(one * 3);
    expect(lfos(6, 'sine').cost.cpu).toBeGreaterThan(one * 30);
  });
});
