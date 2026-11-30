// Settings (Settings.vue) in Storybook: the theme in every host; the ChatGPT account, AI
// settings and updates in a host that lets the person manage them in den-kit; and the data
// den-kit may send in a build that sends it.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h } from 'vue';
import { expect, waitFor } from 'storybook/test';
import type { AIAccount, AIAccountInfo } from '../host/ai.ts';
import type { Analytics, Lifecycle } from '../host/index.ts';
import Settings from './Settings.vue';
import { editorParameters, mount, storySession } from './story-frame.ts';
import { theme, useTheme } from './theme.ts';

/** Signed in with ChatGPT Plus, with two models to choose from. */
const info: AIAccountInfo = {
  settings: { model: '', effort: '' },
  models: [
    { id: 'large', name: 'Large', isDefault: true, efforts: ['low', 'medium', 'high'] },
    { id: 'small', name: 'Small', isDefault: false, efforts: ['low', 'medium'] },
  ],
  codex: { state: 'ok', plan: 'Plus' },
  aiBusy: false,
  signedIn: true,
  login: 'idle',
};
const account: AIAccount = {
  info: async () => info,
  saveSettings: async () => info,
  signIn: async () => {},
  cancelSignIn: async () => {},
  signOut: async () => {},
  reconnect: async () => info,
  openUsage: async () => {},
};
/** An update downloaded and ready to install. */
const lifecycle: Lifecycle = {
  info: async () => ({ version: '0.2.0', update: { state: 'ready', version: '0.2.1' } }),
  checkForUpdates: async () => ({ version: '0.2.0', update: { state: 'ready', version: '0.2.1' } }),
  installUpdate: async () => {},
  onUpdate: () => () => {},
  onShowSettings: () => () => {},
  beforeQuit: () => () => {},
};

/** A build that sends usage data and crash reports, where the person allowed usage data. */
const analytics: Analytics = {
  kinds: ['usage', 'crashes'],
  contact: 'privacy@example.com',
  choice: async () => ({ usage: true, crashes: false }),
  choose: async () => {},
  installId: async () => '3f2c8f8e-5b7a-4c1e-9d2a-6b0e4f1a7c55',
  record: async () => {},
  dropped: async () => 0,
};

/** The Settings dialog with what the host provides. */
const dialog = (host: {
  account: AIAccount | null;
  lifecycle: Lifecycle | null;
  analytics: Analytics | null;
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

/** A host where the person signs in outside den-kit, such as the development host: the theme. */
export const Theme: Story = dialog({ account: null, lifecycle: null, analytics: null });

/** The desktop app: the theme, the ChatGPT account and AI settings, and an update to install. */
export const Account: Story = dialog({ account, lifecycle, analytics: null });

/** A build that sends data: what the person allowed, the install's ID and how to have its data deleted. */
export const Data: Story = {
  ...dialog({ account: null, lifecycle: null, analytics }),
  play: async context => {
    await meta.play(context);
    const { canvasElement } = context;
    await waitFor(() =>
      expect(canvasElement.querySelector('[data-testid=settings-install-id]')?.textContent).toBe(
        '3f2c8f8e-5b7a-4c1e-9d2a-6b0e4f1a7c55',
      ),
    );
    const boxes = canvasElement.querySelectorAll<HTMLInputElement>('input[type=checkbox]');
    await expect([...boxes].map(box => box.checked)).toEqual([true, false]);
  },
};
