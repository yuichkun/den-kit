// The patch (SoundView.vue) in Storybook: modules in their types' colors, cables in the line of
// what they carry along the theme's route, the theme's canvas, and the palette of modules
// beside it (docs/design-system.md).
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h } from 'vue';
import { expect, userEvent, waitFor } from 'storybook/test';
import { catalog } from '../sound/blocks/index.ts';
import { WORKS } from '../screen/showcase/index.ts';
import { applyIntents } from '../work/ops.ts';
import { emptyDocument } from '../work/schema.ts';
import { starter } from '../work/starters.ts';
import SoundView from './SoundView.vue';
import type { KitSession } from './session.ts';
import { editorParameters, mount, patchDrawn, storySession } from './story-frame.ts';

const bass = () => starter('bass', catalog);
const supersaw = () => WORKS.find(w => w.id === 'supersaw')!.build(catalog);
/** The Sound view of the session `open` makes. */
const patch = (open: () => KitSession): StoryObj => ({
  render: () => mount(open(), () => h(SoundView)),
});

const meta = {
  id: 'editor-patch',
  title: 'Editor/Sound',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
  play: async ({ canvasElement }) => {
    await patchDrawn(canvasElement);
  },
} satisfies Meta;

export default meta;
type Story = StoryObj;

/** The Bass starter as it opens: a voice, an oscillator, envelopes, a filter and the output. */
export const Bass: Story = patch(() => storySession(bass()));

/** The filter and the cable into it, selected. */
export const Selected: Story = patch(() => {
  const session = storySession(bass());
  session.select(['filter1']);
  session.selectEdges(['e5']);
  return session;
});

/**
 * What is wrong in a patch, on the modules: a Voice Mix with nothing coming in, a codebox with no
 * code yet, and a block den-kit does not have.
 */
export const Problems: Story = patch(() => {
  const doc = applyIntents(
    bass(),
    [
      { op: 'disconnect', id: 'e10' },
      { op: 'addNode', node: { type: 'kit.codebox', code: '', pos: { x: 348, y: 312 } } },
    ],
    catalog,
  ).doc;
  doc.nodes.gone1 = {
    id: 'gone1',
    type: 'den.retired',
    pos: { x: 732, y: 312 },
    config: {},
    values: {},
  };
  return storySession(doc);
});

/** A part used as seven copies side by side: its thick cables carry one signal per copy. */
export const PartsAndCopies: Story = patch(() => storySession(supersaw()));

/** Inside that part: the way back to the main patch, and hearing the part alone. */
export const InsideAPart: Story = patch(() => {
  const session = storySession(supersaw());
  session.enterPart('saw1');
  return session;
});

/** The main patch while one of its parts is heard alone. */
export const HearingAPartAlone: Story = patch(() => {
  const session = storySession(supersaw());
  session.setSolo(['saw1']);
  return session;
});

/** A patch narrower than the palette's categories and two tiles: the categories become tabs above the tiles. */
export const Narrow: Story = {
  render: () =>
    // The patch fills its positioned container, as the workspace in App.vue is.
    mount(
      storySession(bass()),
      () => h(SoundView),
      'display:block;position:relative;height:100vh;width:520px',
    ),
  play: async ({ canvasElement }) => {
    await patchDrawn(canvasElement);
    await waitFor(() => expect(canvasElement.querySelector('.grid-palette.narrow')).not.toBeNull());
  },
};

/**
 * A beat: a Step Sequencer whose rows play three Samplers. Pressing a step turns it on or off.
 */
export const Steps: Story = {
  ...patch(() =>
    storySession(
      applyIntents(
        emptyDocument('Beat'),
        [
          {
            op: 'addNode',
            node: {
              id: 'seq1',
              type: 'kit.stepSequencer',
              pos: { x: 0, y: 0 },
              values: { a1: true, a5: true, a9: true, a13: true, b5: true, b13: true, c3: true },
            },
          },
          ...['kick', 'snare', 'hat'].map((id, k) => ({
            op: 'addNode' as const,
            node: { id, type: 'den.samplePlayer', label: id, pos: { x: 480, y: k * 132 } },
          })),
          { op: 'addNode', node: { id: 'mix1', type: 'kit.mix', pos: { x: 660, y: 0 } } },
          { op: 'addNode', node: { id: 'out1', type: 'kit.out', pos: { x: 840, y: 0 } } },
          ...['kick', 'snare', 'hat'].flatMap((id, k) => [
            {
              op: 'connect' as const,
              from: { node: 'seq1', port: 'abc'[k]! },
              to: { node: id, port: 'gate' },
            },
            {
              op: 'connect' as const,
              from: { node: id, port: 'out' },
              to: { node: 'mix1', port: `in${k + 1}` },
            },
          ]),
          {
            op: 'connect',
            from: { node: 'mix1', port: 'out' },
            to: { node: 'out1', port: 'left' },
          },
        ],
        catalog,
      ).doc,
    ),
  ),
  play: async ({ canvasElement }) => {
    await patchDrawn(canvasElement);
    const step = (id: string) => canvasElement.querySelector<HTMLElement>(`[data-step="${id}"]`)!;
    await expect(step('a1')).toHaveAttribute('aria-pressed', 'true');
    await expect(step('c7')).toHaveAttribute('aria-pressed', 'false');
    await userEvent.click(step('c7'));
    await expect(step('c7')).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(step('a1'));
    await expect(step('a1')).toHaveAttribute('aria-pressed', 'false');
  },
};
