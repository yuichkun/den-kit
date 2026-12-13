// Patch values, their publication marks and the signals a pair of monitors follows.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { expect, userEvent } from 'storybook/test';
import { h } from 'vue';
import { controlFor } from '../screen/controls.ts';
import { catalog } from '../sound/blocks/index.ts';
import { applyIntents } from '../work/ops.ts';
import { emptyDocument } from '../work/schema.ts';
import SoundView from './SoundView.vue';
import { editorParameters, mount, patchDrawn, storySession } from './story-frame.ts';

const meta = {
  id: 'editor-patch-controls',
  title: 'Editor/Sound controls',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
} satisfies Meta;

export default meta;

/** Only published names carry the UI mark, including controls hidden on the UI. */
export const Published: StoryObj = {
  render: () => {
    const session = storySession(emptyDocument('Published controls'));
    session.commit([
      { op: 'addNode', node: { id: 'osc', type: 'den.oscillator', pos: { x: 0, y: 0 } } },
      { op: 'addNode', node: { id: 'env', type: 'den.envelope', pos: { x: 264, y: 0 } } },
      { op: 'addNode', node: { id: 'level', type: 'kit.value', pos: { x: 0, y: 192 } } },
      { op: 'addNode', node: { id: 'hold', type: 'ui.toggle', pos: { x: 264, y: 192 } } },
      { op: 'addNode', node: { id: 'sum', type: 'kit.add', pos: { x: 432, y: 192 } } },
      { op: 'connect', from: { node: 'hold', port: 'out' }, to: { node: 'env', port: 'gate' } },
    ]);
    for (const [node, port] of [
      ['osc', 'frequency'],
      ['env', 'attack'],
      ['env', 'release'],
      ['level', 'value'],
      ['sum', 'a'],
    ] as const)
      session.commit(controlFor(session.doc.value, catalog, { node, port, publish: true }).intents);
    return mount(session, () => h(SoundView));
  },
  play: async ({ canvasElement }) => {
    await patchDrawn(canvasElement);
    const marks = (id: string, where: string) =>
      Array.from(canvasElement.querySelectorAll(`[data-node="${id}"] ${where} .ui-mark`), el =>
        el.getAttribute('data-published-port'),
      );
    await expect(marks('env', '.name')).toEqual(['attack', 'release']);
    await expect(marks('sum', '.plabel')).toEqual(['a']);
    for (const id of ['level', 'hold']) await expect(marks(id, '.title')).toEqual(['value']);
    await expect(canvasElement.querySelectorAll('[data-published-port]')).toHaveLength(6);
  },
};

export const Values: StoryObj = {
  render: () => {
    const { doc } = applyIntents(
      emptyDocument('Values'),
      [
        {
          op: 'addNode',
          node: {
            id: 'frequency',
            type: 'kit.value',
            label: 'Frequency',
            pos: { x: 0, y: 0 },
            config: { min: 20, max: 20000, scale: 'log', unit: 'Hz' },
            values: { value: 220 },
          },
        },
        {
          op: 'addNode',
          node: {
            id: 'knob',
            type: 'ui.knob',
            binding: { node: 'frequency', port: 'value' },
            config: { min: 20, max: 20000, scale: 'log', unit: 'Hz' },
          },
        },
        {
          op: 'addNode',
          node: {
            id: 'int',
            type: 'kit.value',
            config: { integer: true },
            values: { value: 7 },
            pos: { x: 0, y: 108 },
          },
        },
        {
          op: 'addNode',
          node: { id: 'toggle', type: 'ui.toggle', patchOnly: true, pos: { x: 0, y: 216 } },
        },
        {
          op: 'addNode',
          node: { id: 'button', type: 'ui.button', patchOnly: true, pos: { x: 156, y: 216 } },
        },
        {
          op: 'addNode',
          node: { id: 'pad', type: 'ui.xy', patchOnly: true, pos: { x: 312, y: 216 } },
        },
        { op: 'addNode', node: { id: 'osc', type: 'den.oscillator', pos: { x: 228, y: 0 } } },
        {
          op: 'addNode',
          node: { id: 'scope', type: 'ui.scope', patchOnly: true, pos: { x: 504, y: 0 } },
        },
        {
          op: 'addNode',
          node: { id: 'meter', type: 'ui.meter', patchOnly: true, pos: { x: 504, y: 108 } },
        },
        {
          op: 'connect',
          from: { node: 'frequency', port: 'out' },
          to: { node: 'osc', port: 'frequency' },
        },
        { op: 'connect', from: { node: 'osc', port: 'out' }, to: { node: 'scope', port: 'in' } },
        { op: 'connect', from: { node: 'osc', port: 'out' }, to: { node: 'meter', port: 'in' } },
      ],
      catalog,
    );
    return mount(storySession(doc), () => h(SoundView));
  },
  play: async ({ canvasElement }) => {
    await patchDrawn(canvasElement);
    await expect(
      canvasElement.querySelector('[data-node=frequency] [data-published-port=value]'),
    ).toBeVisible();
    await expect(canvasElement.querySelector('[data-node=knob]')).toBeNull();
    const values = [...canvasElement.querySelectorAll('button')].find(
      b => b.textContent === 'Values',
    )!;
    await userEvent.click(values);
    await expect(canvasElement.querySelector('[data-type="kit.int"]')).toBeVisible();
  },
};
