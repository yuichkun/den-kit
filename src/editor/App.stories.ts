// den-kit's whole window (App.vue) in Storybook: the toolbar, the inspector, the patch, the
// keyboard bar and the AI panel around a work, and the overlay den-kit opens behind.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h } from 'vue';
import { expect, waitFor } from 'storybook/test';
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

/** A host without a workspace: the Project view is there, and its tools never start. */
const noWorkspace: PodFactory = {
  kind: null,
  reason: 'Storybook has no project workspace.',
  fix: 'Open the editor to use project tools.',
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

/** A work open in the patch view, with the sound running and the AI panel beside it. */
export const Window: Story = shell(true);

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
