// Settings for appearance, sound, the data den-kit may send, accounts, AI and app updates.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h } from 'vue';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import type { AIAccess, AISettingsInfo, AISettingsControl, AccessInfo } from '../host/ai.ts';
import type { AppBuild, ConsentState, Lifecycle } from '../host/index.ts';
import Settings, { type SettingsSection } from './Settings.vue';
import { accountSettings } from './account-settings.ts';
import { dataConsent, type DataConsentView } from './data-consent.ts';
import {
  editorParameters,
  mount,
  STORY_INSTALL,
  STORY_POLICY,
  storyConsent,
  storySession,
} from './story-frame.ts';
import { theme, useTheme } from './theme.ts';

const build: AppBuild = { version: '0.2.0', commit: 'a17e4c9b612d4163bd94a9703e2d7f06ac301b58' };

/** An update downloaded and ready to install. */
const lifecycle: Lifecycle = {
  info: async () => ({ version: build.version, update: { state: 'ready', version: '0.2.1' } }),
  checkForUpdates: async () => ({
    version: build.version,
    update: { state: 'ready', version: '0.2.1' },
  }),
  installUpdate: async () => {},
  onUpdate: () => () => {},
  onShowSettings: () => () => {},
  beforeQuit: () => () => {},
};

/** The Settings dialog with what the host provides. */
type DialogHost = {
  build?: AppBuild;
  lifecycle: Lifecycle | null;
  account?: ReturnType<typeof accountSettings>;
  data?: DataConsentView;
  access?: AIAccess;
  settings?: AISettingsControl;
  section?: SettingsSection;
};
const dialog = (host: DialogHost | (() => DialogHost)): StoryObj => ({
  render: () => {
    // Settings shows the person's choice: the theme picked in the toolbar is kept as it.
    useTheme(theme.value.id, { keep: true });
    const props = typeof host === 'function' ? host() : host;
    return mount(storySession(), () => h(Settings, props));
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

const email = 'studio@example.com';
/** The account settings of a host with accounts, signed in or not. */
const accountOf = (signedIn = false) =>
  accountSettings({
    state: async () => ({ signedIn, email: signedIn ? email : undefined, features: [] }),
    signIn: async () => {
      signedIn = true;
    },
    signOut: async () => {
      signedIn = false;
    },
    fetch: async () => new Response(null, { status: 404 }),
  });
const account = (): DialogHost => ({ lifecycle: null, build, account: accountOf() });
export const SignedIn: Story = {
  ...dialog(account),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await userEvent.click(await view.findByTestId('settings-account'));
    await userEvent.click(await view.findByRole('button', { name: /Sign in with Google/i }));
    await expect(await view.findByText(email)).toBeVisible();
    await expect(view.getByRole('button', { name: /Sign out/i })).toBeEnabled();
  },
};

export const SignedOut: Story = {
  ...dialog(account),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await userEvent.click(await view.findByTestId('settings-account'));
    await userEvent.click(await view.findByRole('button', { name: /Sign in with Google/i }));
    await userEvent.click(await view.findByRole('button', { name: /Sign out/i }));
    await expect(await view.findByRole('button', { name: /Sign in with Google/i })).toBeEnabled();
    await expect(view.queryByText(email)).toBeNull();
  },
};

export const UpdateReady: Story = dialog({ lifecycle, build, section: 'updates' });

/** A download in progress, with no second check or restart while it runs. */
export const DownloadingUpdate: Story = {
  ...dialog({
    lifecycle: {
      ...lifecycle,
      info: async () => ({
        version: build.version,
        update: { state: 'downloading', version: '0.2.1', percent: 42 },
      }),
    },
    build,
    section: 'updates',
  }),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    const status = await view.findByTestId('desktop-update');
    await expect(status).toHaveTextContent('Downloading den-kit 0.2.1… 42%');
    await expect(status.querySelector('.activity-indicator')).toBeVisible();
    await expect(view.queryByTestId('desktop-update-install')).toBeNull();
    await expect(view.queryByTestId('desktop-update-check')).toBeNull();
  },
};

/** Usage data goes to the account service, so the host has accounts. */
const data =
  (of: 'device' | 'account', settings: Partial<Extract<ConsentState, { is: 'answered' }>> = {}) =>
  (): DialogHost => ({
    lifecycle: null,
    build,
    section: 'data',
    account: accountOf(of === 'account'),
    data: dataConsent(
      storyConsent({
        is: 'answered',
        of,
        usage: { install: STORY_INSTALL },
        crashes: false,
        untold: [],
        ...settings,
      }),
    ),
  });
/** What the person allowed, the ID their usage data carries and where to write about it. */
export const Data: Story = {
  ...dialog(data('device')),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await expect(await view.findByTestId('settings-install-id')).toHaveTextContent(STORY_INSTALL);
    const usage = view.getByTestId('settings-data-usage');
    const crashes = view.getByTestId('settings-data-crashes');
    await expect(usage).toBeChecked();
    await expect(crashes).not.toBeChecked();
    await expect(view.queryByTestId('settings-data-account')).toBeNull();
    await expect(view.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute(
      'href',
      STORY_POLICY,
    );
    await userEvent.click(crashes);
    await waitFor(() => expect(crashes).toBeChecked());
    // Turning usage data off takes its ID away with it.
    await userEvent.click(usage);
    await waitFor(() => expect(view.queryByTestId('settings-install-id')).toBeNull());
    await expect(view.getByTestId('settings-data')).toHaveTextContent('Crash reports on');
  },
};
/** Signed in: the answer is the account's. */
export const DataOfAccount: Story = {
  ...dialog(data('account')),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await expect(await view.findByTestId('settings-data-account')).toBeVisible();
  },
};

/** Both switches are off here even though the account still allows both. */
export const DataLocalOff: Story = {
  ...dialog(data('account', { usage: null, localOff: ['usage', 'crashes'] })),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await expect(await view.findByTestId('settings-data-local')).toHaveTextContent(
      'Your account still allows usage data and crash reports.',
    );
    for (const kind of ['usage', 'crashes']) {
      await expect(view.getByTestId(`settings-data-local-${kind}`)).toBeVisible();
      await expect(view.getByTestId(`settings-data-${kind}`)).not.toBeChecked();
    }
    await expect(view.queryByTestId('settings-data-account')).toBeNull();
    await expect(view.getByRole('button', { name: 'Turn off for my account' })).toBeEnabled();
  },
};

/** Applying the one local opt-out leaves the other switch and its install ID alone. */
export const ApplyLocalOff: Story = {
  ...dialog(data('account', { localOff: ['crashes'] })),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    const apply = await view.findByTestId('settings-data-apply-local-off');
    await expect(view.queryByTestId('settings-data-local-usage')).toBeNull();
    await expect(view.getByTestId('settings-data-local-crashes')).toBeVisible();
    await userEvent.click(apply);
    await expect(await view.findByTestId('settings-data-account')).toBeVisible();
    await expect(view.queryByTestId('settings-data-local')).toBeNull();
    await expect(view.getByTestId('settings-data-crashes')).not.toBeChecked();
    await expect(view.getByTestId('settings-data-usage')).toBeChecked();
    await expect(view.getByTestId('settings-install-id')).toHaveTextContent(STORY_INSTALL);
  },
};

/** The account has not yet confirmed what it allows. */
export const DataChecking: Story = {
  ...dialog(data('account', { usage: null, checking: true, localOff: ['usage'] })),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await expect(await view.findByTestId('settings-data-checking')).toBeVisible();
    await expect(view.getByTestId('settings-data-local-usage')).toBeVisible();
    await expect(view.queryByTestId('settings-data-account')).toBeNull();
    await expect(view.queryByTestId('settings-data-apply-local-off')).toBeNull();
    await expect(view.getByTestId('settings-data-usage')).toBeEnabled();
  },
};

/** The switches show what the device can send while an account change waits. */
export const DataPending: Story = {
  ...dialog(data('account', { pending: true, localOff: ['crashes'] })),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await expect(await view.findByTestId('settings-data-pending')).toBeVisible();
    await expect(view.getByTestId('settings-data-local-crashes')).toBeVisible();
    await expect(view.queryByTestId('settings-data-account')).toBeNull();
    await expect(view.queryByTestId('settings-data-apply-local-off')).toBeNull();
    await expect(view.getByTestId('settings-data-crashes')).toBeEnabled();
  },
};

const fast = {
  id: 'fast',
  name: 'Fast',
  description: 'Faster replies can use more of your plan allowance.',
};
const choices: AISettingsInfo = {
  aiBusy: false,
  settings: { model: 'studio', effort: 'high', speed: 'fast' },
  models: [
    {
      id: 'studio',
      name: 'Studio',
      isDefault: true,
      efforts: ['low', 'medium', 'high'],
      speeds: [fast],
    },
    {
      id: 'studio-mini',
      name: 'Studio Mini',
      isDefault: false,
      efforts: ['low', 'medium'],
      speeds: [],
    },
  ],
  runtime: {
    state: 'ok',
    model: 'Studio',
    capabilities: { images: true, subAgents: 4, webSearch: false, conversations: 'kept' },
    plan: null,
  },
};
const settings: AISettingsControl = { info: async () => choices, save: async () => choices };
function connections(): DialogHost {
  const info: AccessInfo = {
    ways: [
      {
        id: 'plan',
        kind: 'sign-in',
        name: 'Studio plan',
        note: 'Requests use your plan allowance.',
        usage: true,
        account: email,
        choice: { model: 'Studio', effort: 'high', speed: 'Fast' },
        state: { is: 'on' },
      },
      {
        id: 'first-key',
        kind: 'key',
        name: 'Studio API key',
        note: 'Enter a key in the app window.',
        usage: false,
        state: { is: 'off' },
      },
      {
        id: 'second-key',
        kind: 'key',
        name: 'Workshop API key',
        usage: false,
        state: { is: 'off' },
      },
      {
        id: 'local',
        kind: 'local',
        name: 'On this computer',
        usage: false,
        choice: { model: 'Studio Mini', effort: '', speed: '' },
        state: { is: 'on' },
      },
    ],
    using: 'plan',
    aiBusy: false,
  };
  const access: AIAccess = {
    info: async () => structuredClone(info),
    turnOn: async id => {
      info.ways.find(w => w.id === id)!.state = { is: 'on' };
      info.using = id;
    },
    remove: async id => {
      info.ways.find(w => w.id === id)!.state = { is: 'off' };
      if (info.using === id) info.using = info.ways.find(w => w.state.is === 'on')?.id ?? null;
    },
    use: async id => {
      info.using = id;
    },
    cancel: async () => {},
    reconnect: async () => {},
    openUsage: async () => {},
  };
  return {
    lifecycle,
    build,
    access,
    settings: { info: async () => (info.using ? choices : null), save: settings.save },
  };
}
export const Connections: Story = dialog(connections);
export const DevelopmentHost: Story = dialog({ lifecycle: null, settings, build });
