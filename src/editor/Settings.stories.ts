// Settings (Settings.vue) in Storybook: the theme in every host, and the AI's settings, the
// ChatGPT account or an API key, and updates in the hosts that let the person manage them in
// den-kit.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h } from 'vue';
import { expect, waitFor } from 'storybook/test';
import type { AIAccount, AIAccountInfo, AISettingsControl, AISettingsInfo } from '../host/ai.ts';
import type { Lifecycle } from '../host/index.ts';
import Settings from './Settings.vue';
import { editorParameters, mount, storySession } from './story-frame.ts';
import { theme, useTheme } from './theme.ts';

/** Two models to choose from; the default one also answers faster. */
const ai: AISettingsInfo = {
  settings: { model: '', effort: '', speed: '' },
  models: [
    {
      id: 'large',
      name: 'Large',
      isDefault: true,
      efforts: ['low', 'medium', 'high'],
      speeds: [{ id: 'fast', name: 'Fast', description: '2x speed, increased usage' }],
    },
    { id: 'small', name: 'Small', isDefault: false, efforts: ['low', 'medium'], speeds: [] },
  ],
  codex: { state: 'ok', plan: 'Plus' },
  aiBusy: false,
};
const settings: AISettingsControl = { info: async () => ai, save: async () => ai };
/** Signed in with ChatGPT Plus. */
const info: AIAccountInfo = {
  codex: { state: 'ok', plan: 'Plus' },
  aiBusy: false,
  signedIn: true,
  login: 'idle',
};
const account: AIAccount = {
  info: async () => info,
  signIn: async () => {},
  cancelSignIn: async () => {},
  signOut: async () => {},
  reconnect: async () => info,
  openUsage: async () => {},
  key: { use: async () => {}, remove: async () => {} },
};
/** Not signed in, in a host that also takes an API key. */
const signedOut: AIAccountInfo = {
  codex: { state: 'login' },
  aiBusy: false,
  signedIn: false,
  login: 'idle',
};
/** Running on a key the person entered. */
const onKey: AIAccountInfo = {
  codex: { state: 'ok' },
  aiBusy: false,
  signedIn: false,
  key: true,
  login: 'idle',
};
const accountWith = (state: AIAccountInfo): AIAccount => ({
  ...account,
  info: async () => state,
  reconnect: async () => state,
});
/** The development host keeps a choice until it stops, and says so. */
const development: AISettingsInfo = {
  ...ai,
  note: 'A choice here lasts until `vp run dev` stops. To keep it, set KIT_CODEX_MODEL, KIT_CODEX_EFFORT or KIT_CODEX_SPEED in .env.',
};
const developmentSettings: AISettingsControl = {
  info: async () => development,
  save: async () => development,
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

/** The Settings dialog with what the host provides. */
const dialog = (host: {
  settings: AISettingsControl | null;
  account: AIAccount | null;
  lifecycle: Lifecycle | null;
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

/** A host that lets the person manage nothing else in den-kit: the theme. */
export const Theme: Story = dialog({ settings: null, account: null, lifecycle: null });

/** The desktop app: the theme, the ChatGPT account and AI settings, and an update to install. */
export const Account: Story = dialog({ settings, account, lifecycle });

/** Not signed in: ChatGPT sign-in, or an OpenAI API key for a person without a ChatGPT plan. */
export const SignedOut: Story = dialog({
  settings: { info: async () => null, save: async () => ai },
  account: accountWith(signedOut),
  lifecycle: null,
});

/** AI running on an API key, which the person can remove. */
export const ApiKey: Story = dialog({
  settings: { info: async () => ({ ...ai, codex: { state: 'ok' } }), save: async () => ai },
  account: accountWith(onKey),
  lifecycle: null,
});

/** The development host: the theme, and AI settings that last until `vp run dev` stops. */
export const DevelopmentHost: Story = dialog({
  settings: developmentSettings,
  account: null,
  lifecycle: null,
});
