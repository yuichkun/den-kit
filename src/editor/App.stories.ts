// den-kit's whole window (App.vue) in Storybook: the toolbar, the inspector, the patch, the
// keyboard bar and the AI panel around a work, and the overlay den-kit opens behind.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h, nextTick } from 'vue';
import { expect, waitFor } from 'storybook/test';
import { emptyDocument } from '../work/schema.ts';
import { kitFiles } from '../screen/kit-files.ts';
import type { PodFactory } from '../host/index.ts';
import { PodSession } from '../workspace/pod-session.ts';
import App from './App.vue';
import {
  editorParameters,
  mount,
  patchDrawn,
  storySession,
  type StoryPart,
  withAI,
} from './story-frame.ts';

/** A host without a workspace: the Code view is there, and its tools never start. */
const noWorkspace: PodFactory = {
  kind: null,
  reason: 'Storybook has no code workspace.',
  fix: 'Open the editor to use code tools.',
};

/** den-kit's window on the Bass starter, with the sound `running` or not started yet. */
const shell = (running: boolean): StoryObj => ({
  render: () => {
    const session = withAI(storySession());
    session.pod = new PodSession(session, noWorkspace, kitFiles());
    if (running) session.engineState.value = 'running';
    return mount(session, () => h(App, { session }));
  },
});

const meta = {
  title: 'Editor/Shell',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
  play: async ({ canvasElement }) => {
    await patchDrawn(canvasElement);
    // The corner says how long the compile took, once the work has compiled.
    await waitFor(() =>
      expect(canvasElement.querySelector('[data-testid=compile-status]')?.textContent).toMatch(/✓/),
    );
  },
} satisfies Meta;

export default meta;
type Story = StoryObj;

/** A work open in the Sound view, with the sound running and the AI panel beside it. */
export const Window: Story = {
  ...shell(true),
  play: async context => {
    await meta.play(context);
    const canvas = context.canvasElement;
    const tab = canvas.querySelector('[data-testid=view-code]')!;
    const { state } = canvas.querySelector<StoryPart>('story-part')!.session!.pod!;
    const initial = state.value;
    try {
      for (const status of ['off', 'unavailable', 'ready'] as const) {
        state.value = status;
        await nextTick();
        await expect(tab.querySelector('.pod-dot')).toBeNull();
      }
      for (const status of ['booting', 'syncing', 'installing', 'starting', 'failed'] as const) {
        state.value = status;
        await nextTick();
        await expect(tab.querySelector('.pod-dot')).toBeVisible();
        await expect(tab).toHaveAttribute(
          'title',
          status === 'failed' ? 'Code tools need attention' : 'Preparing code tools',
        );
      }
    } finally {
      state.value = initial;
    }
  },
};

/** A published frequency stays on the oscillator, with the same knob on the plugin. */
export const PublishedInput: Story = {
  render: () => {
    const session = storySession(emptyDocument('Oscillator'));
    session.engineState.value = 'running';
    session.commit([
      { op: 'addNode', node: { id: 'osc1', type: 'den.oscillator', pos: { x: 0, y: 0 } } },
      {
        op: 'addNode',
        node: { id: 'gain1', type: 'kit.gain', pos: { x: 252, y: 0 }, values: { gain: 0.1 } },
      },
      { op: 'addNode', node: { id: 'out1', type: 'kit.out', pos: { x: 456, y: 0 } } },
      { op: 'connect', from: { node: 'osc1', port: 'out' }, to: { node: 'gain1', port: 'in' } },
      { op: 'connect', from: { node: 'gain1', port: 'out' }, to: { node: 'out1', port: 'left' } },
    ]);
    session.select(['osc1']);
    return mount(session, () => h(App, { session }));
  },
  play: async context => {
    await meta.play(context);
    const canvas = context.canvasElement;
    await expect(
      Array.from(canvas.querySelectorAll('.toolbar .tabs button'), b => b.textContent?.trim()),
    ).toEqual(['Sound', 'UI']);
    const modules = () => canvas.querySelectorAll('.vue-flow__node').length;
    const before = modules();
    const tab = canvas.querySelector('[data-testid=view-ui] .ui-mark')!;
    await expect(tab).toBeVisible();
    await expect(canvas.querySelector('[data-published-port=frequency]')).toBeNull();
    canvas.querySelector<HTMLButtonElement>('[data-expose=frequency]')!.click();
    await waitFor(() =>
      expect(canvas.querySelector('[data-published-port=frequency]')).toBeVisible(),
    );
    const icon = getComputedStyle(tab).maskImage;
    await expect(icon).not.toBe('none');
    for (const selector of [
      '[data-published=frequency] .ui-mark',
      '.name [data-published-port=frequency]',
    ]) {
      const mark = canvas.querySelector(selector)!;
      await expect(mark).toBeVisible();
      await expect(getComputedStyle(mark).maskImage).toBe(icon);
    }
    await expect(modules()).toBe(before);
    await expect(canvas.querySelector('[data-node=osc1] .grid-knob')).toBeVisible();
  },
};

/** The work's Assets, reached directly from the rail. */
export const Assets: Story = {
  ...shell(true),
  play: async context => {
    await meta.play(context);
    const find = (id: string) =>
      context.canvasElement.querySelector<HTMLElement>(`[data-testid="${id}"]`);
    find('inspector-close')?.click();
    await waitFor(() => expect(find('assets-open')).toBeVisible());
    find('assets-open')!.click();
    await waitFor(() => expect(find('asset-panel')).toBeVisible());
  },
};

/** den-kit opens behind this overlay: the first click or key starts the sound. */
export const Start: Story = {
  ...shell(false),
  play: async context => {
    await meta.play(context);
    // Two stories can open Bass together. Editing the other copy must leave this one alone.
    const open = context.canvasElement.querySelector<StoryPart>('story-part')!.session!;
    const other = storySession();
    const original = open.doc.value.name;
    await expect(other.doc.value.name).toBe(original);
    await expect(other.doc.value.id).not.toBe(open.doc.value.id);
    await expect(other.commit([{ op: 'setName', name: 'Other bass' }]).ok).toBe(true);
    await expect(other.doc.value.name).toBe('Other bass');
    await expect(open.doc.value.name).toBe(original);
    await expect(open.refused.value).toBeNull();
    await expect(other.refused.value).toBeNull();
  },
};
