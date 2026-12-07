// The search for adding a module (Palette.vue) in Storybook: Tab on the patch opens it over the
// canvas, with every block, control and part of the work by name.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h } from 'vue';
import { expect, userEvent, waitFor } from 'storybook/test';
import PatchView from './PatchView.vue';
import { editorParameters, mount, patchDrawn, storySession } from './story-frame.ts';

/** Tab on the patch, once it is drawn, opens the search with its field ready to type in. */
async function open(canvas: HTMLElement) {
  await patchDrawn(canvas);
  await userEvent.keyboard('{Tab}');
  await waitFor(() =>
    expect(document.activeElement).toBe(canvas.querySelector('[data-testid=palette-search]')),
  );
}

const meta = {
  title: 'Editor/Palette',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
  render: () => mount(storySession(), () => h(PatchView)),
} satisfies Meta;

export default meta;
type Story = StoryObj;

/** Opened: everything that can be added, in order. */
export const Open: Story = {
  play: async ({ canvasElement }) => {
    await open(canvasElement);
  },
};

/** Searching for a filter: the best matches first, the second one picked with the arrow key. */
export const Search: Story = {
  play: async ({ canvasElement }) => {
    await open(canvasElement);
    await userEvent.keyboard('filter{ArrowDown}');
    await expect(canvasElement.querySelectorAll('.palette li.active')).toHaveLength(1);
    // The field says which match is picked, for assistive technology.
    const field = canvasElement.querySelector('[data-testid=palette-search]')!;
    await expect(field.getAttribute('aria-activedescendant')).toBe(
      canvasElement.querySelector('.palette li.active')!.id,
    );
  },
};

/** Picking far down the list with the arrow key: the list scrolls to keep the pick in view. */
export const PickedFarDown: Story = {
  play: async ({ canvasElement }) => {
    await open(canvasElement);
    await userEvent.keyboard('{ArrowDown}'.repeat(20));
    const list = canvasElement.querySelector('.palette ul')!.getBoundingClientRect();
    await waitFor(() => {
      const picked = canvasElement.querySelector('.palette li.active')!.getBoundingClientRect();
      expect(picked.top).toBeGreaterThanOrEqual(list.top);
      expect(picked.bottom).toBeLessThanOrEqual(list.bottom);
    });
  },
};
