// The keyboard bar (KeyboardBar.vue) in Storybook, at the bottom of the window: the plugin's
// keyboard control drawn in the theme's key colors, with a chord held, and the rail it folds to.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h } from 'vue';
import KeyboardBar from './KeyboardBar.vue';
import { editorParameters, mount, storySession } from './story-frame.ts';

const meta = {
  title: 'Editor/Keyboard bar',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
} satisfies Meta;

export default meta;
type Story = StoryObj;

const bar = (session: ReturnType<typeof storySession>, open: boolean) =>
  mount(
    session,
    () => h('div', { class: 'bottom' }, [h(KeyboardBar, { open })]),
    'display:flex;flex-direction:column;justify-content:flex-end;height:100vh',
  );

/** C minor held: white and black keys down among the others. */
export const Chord: Story = {
  render: () => {
    const session = storySession();
    for (const note of [48, 51, 55]) session.noteOn(note);
    return bar(session, true);
  },
};

/** Folded to a rail with the button that opens the keys again. */
export const Folded: Story = {
  render: () => bar(storySession(), false),
};
