// Patch values, their publication marks and the signals a pair of monitors follows.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { expect, userEvent } from 'storybook/test';
import { h } from 'vue';
import { catalog } from '../sound/blocks/index.ts';
import { applyIntents } from '../work/ops.ts';
import { emptyDocument } from '../work/schema.ts';
import PatchView from './PatchView.vue';
import { editorParameters, mount, patchDrawn, storySession } from './story-frame.ts';

const meta = {
  id: 'editor-patch-controls',
  title: 'Editor/Sound controls',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
} satisfies Meta;

export default meta;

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
    return mount(storySession(doc), () => h(PatchView));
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
