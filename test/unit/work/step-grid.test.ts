// A module with a grid (the Step Sequencer): its steps are inputs of the node,
// drawn on the module instead of on its edge, and the module is as big as its grid.
import { describe, expect, it } from 'vite-plus/test';
import { catalog } from '../../../src/sound/blocks/index.ts';
import { gridWidth, moduleBox, STEP, visibleInputs } from '../../../src/work/layout.ts';
import type { PatchNode } from '../../../src/work/schema.ts';

const sequencer = (config: Record<string, number> = {}): PatchNode => ({
  id: 'seq1',
  type: 'kit.stepSequencer',
  pos: { x: 0, y: 0 },
  config,
  values: {},
});

describe('the step grid', () => {
  it('has a gate input for each step of each row, and a gate output for each row', () => {
    const node = sequencer({ rows: 3, steps: 8 });
    const grid = catalog.grid(node);
    expect(grid.map(row => row.length)).toEqual([8, 8, 8]);
    expect(grid[2]![7]).toBe('c8');
    for (const id of grid.flat()) expect(catalog.input(node, id)?.type).toBe('gate');
    expect(catalog.outputs(node).map(p => p.id)).toEqual(['a', 'b', 'c']);
    expect(catalog.grid({ ...node, type: 'den.lfo' })).toEqual([]);
  });

  it('starts with four rows of sixteen steps', () => {
    expect(catalog.grid(sequencer()).map(row => row.length)).toEqual([16, 16, 16, 16]);
  });

  it('keeps the steps off the edge of the module', () => {
    const { shown, hidden } = visibleInputs(catalog, sequencer(), new Set(), false);
    expect(shown.map(p => p.id)).toEqual(['bpm', 'swing', 'run', 'reset']);
    expect(hidden).toBe(0);
  });

  it('puts a step with a cable in on the edge, so the cable has an end', () => {
    const cabled = new Set(['b3']);
    expect(visibleInputs(catalog, sequencer(), cabled, false).shown.map(p => p.id)).toContain('b3');
    expect(visibleInputs(catalog, sequencer(), cabled, true).shown.map(p => p.id)).toEqual([
      'bpm',
      'swing',
      'run',
      'reset',
      'b3',
    ]);
  });

  it('makes the module as wide as its steps and as tall as its rows', () => {
    const small = moduleBox(catalog, sequencer({ rows: 4, steps: 16 }));
    const big = moduleBox(catalog, sequencer({ rows: 8, steps: 32 }));
    expect(small.face).toBeGreaterThanOrEqual(gridWidth(16));
    expect(big.face).toBeGreaterThanOrEqual(gridWidth(32));
    expect(big.height - small.height).toBe(4 * STEP.row);
  });
});
