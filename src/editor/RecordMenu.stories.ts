// The toolbar's Rec button (RecordMenu.vue) in Storybook: choosing what to record, what is shown where a
// video cannot be made, the mark where the person's account keeps it on, and the button while a recording
// runs.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h } from 'vue';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import { EVERYONE_HAS, type Environment } from '../host/availability.ts';
import type { Host } from '../host/index.ts';
import RecordMenu from './RecordMenu.vue';
import { editorParameters, mount, storySession } from './story-frame.ts';

const meta = {
  title: 'Editor/Record menu',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
} satisfies Meta;

export default meta;
type Story = StoryObj;

/** A host that gives a video of den-kit's page, in a browser that can do everything a recording needs. */
const everything: Environment = {
  host: { video: { start: async () => ({ is: 'declined' }) } } as unknown as Host,
  browser: { videoFile: 'yes', elementCapture: true },
  account: EVERYONE_HAS,
};

const menu = (environment: Environment, running = false) => {
  const session = storySession(undefined, { environment, running });
  return mount(
    session,
    () =>
      h('div', { class: 'toolbar', style: 'justify-content:flex-end' }, [
        h(RecordMenu, { uiShown: false }),
      ]),
    'display:block;height:320px',
  );
};
const open = async (canvasElement: HTMLElement) => {
  const canvas = within(canvasElement);
  await userEvent.click(canvas.getByTestId('rec-open'));
  await waitFor(() => expect(canvas.getByTestId('rec-menu')).toBeVisible());
  return canvas;
};

/** Everything can be recorded: the plugin screen alone is picked, and a video carries the mark. */
export const Choosing: Story = {
  render: () => menu(everything),
  play: async ({ canvasElement }) => {
    const canvas = await open(canvasElement);
    await expect(canvas.getByTestId('rec-ui')).toHaveAttribute('aria-pressed', 'true');
    await expect(canvas.getByTestId('rec-mark')).toBeChecked();
  },
};

/** The browser is still checking whether it can make a video. */
export const Checking: Story = {
  render: () => menu({ ...everything, browser: { videoFile: 'unknown', elementCapture: true } }),
  play: async ({ canvasElement }) => {
    const canvas = await open(canvasElement);
    await expect(canvas.getByTestId('rec-why')).toHaveTextContent(
      'Checking what this computer can record…',
    );
    await expect(canvas.getByTestId('rec-audio')).toBeEnabled();
  },
};

/** The computer cannot make a video: only the sound can be recorded, and the menu says why. */
export const NoVideo: Story = {
  render: () => menu({ ...everything, browser: { videoFile: 'no', elementCapture: true } }),
  play: async ({ canvasElement }) => {
    const canvas = await open(canvasElement);
    await expect(canvas.getByTestId('rec-window')).toBeDisabled();
    await expect(canvas.getByTestId('rec-why')).toHaveTextContent(
      'This computer cannot make MP4 video.',
    );
  },
};

/** The person's account does not let them leave the mark off. */
export const MarkStays: Story = {
  render: () => menu({ ...everything, account: [] }),
  play: async ({ canvasElement }) => {
    const canvas = await open(canvasElement);
    await expect(canvas.getByTestId('rec-mark')).toBeDisabled();
    await expect(canvas.getByTestId('rec-mark-plan')).toHaveTextContent('Unlimited');
  },
};

/** A recording of the sound runs: the button stops it and shows how long it has run. */
export const Recording: Story = {
  render: () => menu(everything, true),
  play: async ({ canvasElement }) => {
    const canvas = await open(canvasElement);
    await userEvent.click(canvas.getByTestId('rec-audio'));
    await userEvent.click(canvas.getByTestId('rec-start'));
    await waitFor(() => expect(canvas.getByTestId('rec-stop')).toHaveTextContent('0:00'));
  },
};
