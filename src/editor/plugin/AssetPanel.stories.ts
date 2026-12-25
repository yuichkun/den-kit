// A set of sounds and an image at the narrowest panel width. Storybook uses
// the same browser metadata reader and selection controls as the editor.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { h } from 'vue';
import { toneWav } from '../story-tone.ts';
import { editorParameters, mount, storySession, type StoryPart } from '../story-frame.ts';
import AssetPanel from './AssetPanel.vue';

const meta = {
  title: 'Editor/Assets',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
  render: () =>
    mount(
      storySession(),
      () => h('div', { class: 'sidebar' }, [h(AssetPanel, { active: true })]),
      'display:grid;grid-template:100vh / 270px',
    ),
} satisfies Meta;
export default meta;
type Story = StoryObj;

async function populate(canvas: HTMLElement) {
  const session = canvas.querySelector<StoryPart>('story-part')!.session!;
  await session.addAssetFiles([
    new File([new Uint8Array(toneWav(t => 0.1 * Math.exp(-7 * t)))], 'Kick.wav'),
    new File(
      [
        new Uint8Array(
          toneWav(t => 0.1 * Math.exp(-4 * t) * (0.7 + 0.3 * Math.cos(91 * t)), 72000),
        ),
      ],
      'Snare with a long reverb tail.wav',
    ),
    new File(
      [
        '<svg xmlns="http://www.w3.org/2000/svg" width="72" height="72"><circle cx="36" cy="36" r="32"/></svg>',
      ],
      'Dial.svg',
    ),
  ]);
  const view = within(canvas);
  await waitFor(async () => {
    await expect(view.getByText('1.50 s')).toBeVisible();
    await expect(view.getByText('500 ms')).toBeVisible();
    await expect(view.getAllByTestId('asset-waveform')).toHaveLength(2);
  });
  return view;
}

export const Files: Story = {
  play: async ({ canvasElement }) => {
    const view = await populate(canvasElement);
    await userEvent.click(
      view.getByRole('button', { name: 'Snare with a long reverb tail.wav 1.50 s' }),
    );
    await expect(view.getByTestId('asset-detail')).toHaveTextContent(
      'assets/Snare with a long reverb tail.wav',
    );
    const credits = view.getByText('Source and licence');
    const licence = view.getByLabelText('Licence');
    await expect(licence).not.toBeVisible();
    await userEvent.click(credits);
    await expect(licence).toBeVisible();
    await userEvent.click(credits);
    await expect(licence).not.toBeVisible();
    const panel = view.getByTestId('asset-panel');
    await expect(panel.scrollWidth).toBeLessThanOrEqual(panel.clientWidth);
  },
};

export const Audio: Story = {
  play: async ({ canvasElement }) => {
    const view = await populate(canvasElement);
    await userEvent.selectOptions(view.getByLabelText('Asset type'), 'audio');
    await userEvent.click(view.getByRole('checkbox', { name: 'Select all visible files' }));
    await expect(view.getAllByRole('button', { pressed: true })).toHaveLength(2);
    await userEvent.click(view.getByTestId('asset-remove-selection'));
    await expect(view.getByTestId('asset-remove-confirm')).toHaveTextContent('Remove 2');
    await userEvent.click(view.getByRole('button', { name: 'Cancel' }));
    await expect(view.getAllByRole('button', { pressed: true })).toHaveLength(2);
  },
};
