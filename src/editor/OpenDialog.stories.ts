// den-kit's question before a file from the person's system replaces the work (OpenDialog.vue).
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h } from 'vue';
import { expect, fn, userEvent, waitFor, within } from 'storybook/test';
import { EVERYONE_HAS } from '../host/availability.ts';
import type { Host, OpenedFiles } from '../host/index.ts';
import App from './App.vue';
import OpenDialog from './OpenDialog.vue';
import { editorParameters, mount, patchDrawn, storySession } from './story-frame.ts';

export default {
  title: 'Editor/Open dialog',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
} satisfies Meta;

const answered = fn();
/** The question about a file: it takes the focus itself, so a key pressed at once answers nothing. */
export const Asking: StoryObj = {
  render: () =>
    mount(storySession(), () => h(OpenDialog, { name: 'Glass.denkit', onAnswer: answered })),
  play: async ({ canvasElement }) => {
    answered.mockClear();
    const dialog = await within(canvasElement).findByRole('dialog', { name: 'Open Glass.denkit?' });
    await expect(dialog).toHaveAccessibleDescription('This will replace “Bass” and its autosave.');
    await expect(dialog).toHaveFocus();
    await userEvent.keyboard('{Enter} ');
    await expect(answered).not.toHaveBeenCalled();
    await userEvent.tab();
    await expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await userEvent.tab();
    await userEvent.keyboard('{Enter}');
    await expect(answered.mock.calls).toEqual([[true]]);
    // For the snapshot, as the question first shows.
    dialog.focus();
  },
};

/** Another file opened while den-kit asks: the question stays, and a notice names the file. */
export const AnotherFile: StoryObj = {
  render: () => {
    const openedFiles: OpenedFiles = {
      onOpen(listener) {
        void listener.open({ name: 'Glass.denkit', read: async () => ({ is: 'unreadable' }) });
        listener.refused('Drums.denkit');
        return () => {};
      },
    };
    const session = storySession(undefined, {
      environment: {
        host: { openedFiles } as unknown as Host,
        browser: { videoFile: 'no', elementCapture: false },
        account: EVERYONE_HAS,
      },
      running: true,
    });
    session.engineState.value = 'running';
    return mount(session, () => h(App, { session }));
  },
  play: async ({ canvasElement }) => {
    await patchDrawn(canvasElement);
    const dialog = await within(canvasElement).findByRole('dialog', { name: 'Open Glass.denkit?' });
    await waitFor(() =>
      expect(within(dialog).getByRole('status')).toHaveTextContent(
        'Drums.denkit wasn’t opened. Please try again.',
      ),
    );
  },
};
