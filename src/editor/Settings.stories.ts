// Settings for appearance, sound and app updates.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h } from 'vue';
import { expect, waitFor } from 'storybook/test';
import type { AIAccess, AISettingsInfo, AISettingsControl } from '../host/ai.ts';
import type { Lifecycle } from '../host/index.ts';
import Settings from './Settings.vue';
import { editorParameters, mount, storySession } from './story-frame.ts';
import { theme, useTheme } from './theme.ts';

/** An update downloaded and ready to install. */
const lifecycle: Lifecycle = {
  info: async () => ({ version: '0.2.0', update: { state: 'ready', version: '0.2.1' } }),
  checkForUpdates: async () => ({ version: '0.2.0', update: { state: 'ready', version: '0.2.1' } }),
  installUpdate: async () => {},
  onUpdate: () => () => {},
  onShowSettings: () => () => {},
  beforeQuit: () => () => {},
};

/** The Settings dialog with what the host provides. */
const dialog = (host: {
  lifecycle: Lifecycle | null;
  access?: AIAccess;
  settings?: AISettingsControl;
}): StoryObj => ({
  render: () => {
    // Settings shows the person's choice: the theme picked in the toolbar is kept as it.
    useTheme(theme.value.id, { keep: true });
    return mount(storySession(), () => h(Settings, host));
  },
});

const meta = {
  title: 'Editor/Settings',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
  // A person opens Settings once den-kit's fonts have loaded. A select drawn before its font
  // arrives can keep the fallback font in Chromium, so the story draws with the theme's font in.
  loaders: [
    async ({ globals }) => {
      useTheme(globals.editorTheme as string);
      const font = getComputedStyle(document.documentElement).getPropertyValue('--font-ui');
      await Promise.all(
        ['400', '700'].map(weight => document.fonts.load(`${weight} 14px ${font}`)),
      );
    },
  ],
  // The dialog takes the focus once it has what the host says.
  play: async ({ canvasElement }) => {
    await waitFor(() =>
      expect(document.activeElement).toBe(canvasElement.querySelector('[role=dialog]')),
    );
  },
} satisfies Meta;

export default meta;
type Story = StoryObj;

/** Theme and sound in a host without additional settings. */
export const Theme: Story = dialog({ lifecycle: null });

export const UpdateReady: Story = dialog({ lifecycle });

const choices: AISettingsInfo = {
  aiBusy: false,
  settings: { model: 'studio', effort: '', speed: '' },
  models: [{ id: 'studio', name: 'Studio', isDefault: true, efforts: [], speeds: [] }],
  runtime: {
    state: 'ok',
    model: 'Studio',
    capabilities: { images: true, subAgents: 4, webSearch: false, conversations: 'kept' },
    plan: null,
  },
};
const settings: AISettingsControl = { info: async () => choices, save: async () => choices };
const access: AIAccess = {
  info: async () => ({
    ways: [
      {
        id: 'plan',
        kind: 'sign-in',
        name: 'Studio plan',
        note: 'Requests use your plan allowance.',
        usage: true,
        state: { is: 'on' },
      },
      {
        id: 'key',
        kind: 'key',
        name: 'Studio API key',
        note: 'Enter a key in the app window.',
        usage: false,
        state: { is: 'off' },
      },
      { id: 'local', kind: 'local', name: 'On this computer', usage: false, state: { is: 'on' } },
    ],
    using: 'plan',
    aiBusy: false,
  }),
  turnOn: async () => {},
  remove: async () => {},
  use: async () => {},
  cancel: async () => {},
  reconnect: async () => {},
  openUsage: async () => {},
};
export const Connections: Story = dialog({ lifecycle, settings, access });
export const DevelopmentHost: Story = dialog({ lifecycle: null, settings });
