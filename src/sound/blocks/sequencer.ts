// The Step Sequencer: den-kit's own block. den's musicalClock keeps the time; this
// block looks up which steps are on. Each step is a gate input (`a1` is row A,
// step 1), so a pattern is the node's values: turning a step on or off is a
// setValue like any knob, and never recompiles.
//
// A row's gate opens one sample after a step that is on starts and stays open
// until the next one, where it closes for one sample: a Sampler then plays its
// sound to the end and starts again on every hit.
import type { NodeDef, PortDef } from '../../work/catalog.ts';
import type { PatchNode } from '../../work/schema.ts';

const ROWS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'] as const;
const MAX_STEPS = 32;

const count = (node: PatchNode, key: 'rows' | 'steps', fallback: number, max: number) =>
  Math.max(1, Math.min(max, Math.floor(Number(node.config[key] ?? fallback)) || fallback));
const rowsOf = (node: PatchNode) => ROWS.slice(0, count(node, 'rows', 4, ROWS.length));
const stepsOf = (node: PatchNode) => count(node, 'steps', 16, MAX_STEPS);
/** The step inputs of a sequencer, row by row. */
export const sequencerGrid = (node: PatchNode): string[][] =>
  rowsOf(node).map(row => Array.from({ length: stepsOf(node) }, (_, k) => `${row}${k + 1}`));

const SOURCE = `defineSubgraph((config: { sampleRate: number; rows: number; steps: number }) => {
  const rows = '${ROWS.join('')}'.split('').slice(0, config.rows);
  const clock = instantiate(musicalClock, { sampleRate: config.sampleRate, mode: 'tempo', steps: config.steps, stepsPerBeat: 4 }, { name: 'clock' });
  // Written once per sample and read back, so that no row repeats the clock's arithmetic.
  const step = state.i32(0).named('step');
  const waiting = state.bool(false).named('waiting');
  const hit = state.bool(false).named('hit');
  const open = rows.map(row => state.bool(false).named(\`open_\${row}\`));
  return {
    tick(i: Record<string, any>) {
      const stopped = i.reset.or(i.run.not());
      const c = clock.tick({ rate: i.bpm, reset: stopped, seek: bool(false), position: f32(0) });
      step.write(i32(c.step));
      // Swing: every second step starts late, by a fraction of a step.
      const half = f32(step.read()).mul(0.5);
      const late = select(half.sub(half.floor()).gt(0.25), i.swing.clamp(0, 0.5), f32(0));
      const due = c.tick.or(waiting.read());
      hit.write(due.and(c.phase.gte(late)).and(stopped.not()));
      waiting.write(due.and(hit.read().not()).and(stopped.not()));
      const out: Record<string, any> = {};
      rows.forEach((row, r) => {
        let on = bool(false);
        for (let k = 0; k < config.steps; k++) on = on.or(step.read().eq(k).and(i[\`\${row}\${k + 1}\`]));
        const starts = hit.read().and(on);
        out[row] = open[r].read().and(starts.not()).and(stopped.not());
        open[r].write(open[r].read().or(starts).and(stopped.not()));
      });
      return out;
    },
  };
})`;

export const kitSequencers: NodeDef[] = [
  {
    type: 'kit.stepSequencer',
    face: ['bpm', 'swing'],
    kind: 'block',
    title: 'Step Sequencer',
    category: 'modulation',
    scope: 'global',
    stack: false,
    summary: 'Rows of steps played in a loop at a tempo; each row opens a gate on its steps.',
    doc: 'Steps are sixteenth notes at bpm. Each step is a gate input named by row and number (a1 … a16, b1 …): set it with setValue true or false. Each row has a gate output (a, b, …) that opens on a step that is on and stays open until the next one, so a Sampler plays its sound to the end: connect a row to the gate of a Sampler. swing delays every second step by that fraction of a step (0.33 is a triplet feel). run off stops it and goes back to step 1.',
    keywords: ['sequencer', 'steps', 'pattern', 'beat', 'drum machine', 'rhythm', 'clock', 'tempo'],
    config: [
      {
        id: 'rows',
        kind: 'number',
        default: 4,
        min: 1,
        max: ROWS.length,
        integer: true,
        doc: 'Rows: one gate output each.',
      },
      {
        id: 'steps',
        kind: 'number',
        default: 16,
        min: 1,
        max: MAX_STEPS,
        integer: true,
        doc: 'Steps in the loop (sixteenth notes).',
      },
    ],
    inputs: (node: PatchNode): PortDef[] => [
      {
        id: 'bpm',
        type: 'signal',
        role: 'control',
        default: 120,
        min: 20,
        max: 300,
        unit: 'bpm',
        roles: ['rate'],
      },
      {
        id: 'swing',
        type: 'signal',
        role: 'control',
        default: 0,
        min: 0,
        max: 0.5,
        doc: 'How late every second step starts, as a fraction of a step.',
      },
      { id: 'run', type: 'gate', default: true, doc: 'Off: stopped, at step 1.' },
      { id: 'reset', type: 'gate', binding: 'reset', doc: 'Goes back to step 1.' },
      ...sequencerGrid(node)
        .flat()
        .map((id): PortDef => ({ id, type: 'gate', default: false })),
    ],
    outputs: (node: PatchNode): PortDef[] =>
      rowsOf(node).map(row => ({ id: row, type: 'gate', label: row.toUpperCase() })),
    grid: sequencerGrid,
    imports: [
      { module: '@unworklet/core', names: ['defineSubgraph', 'i32'] },
      { module: '@denaudio/den/modulation', names: ['musicalClock'] },
    ],
    kit: { name: 'kitStepSequencer', source: SOURCE },
  },
];
