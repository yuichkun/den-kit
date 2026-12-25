// Sharing an open work in a host with accounts, and the badge where the person's account keeps it on.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h } from 'vue';
import { expect, userEvent, within } from 'storybook/test';
import { EVERYONE_HAS } from '../host/availability.ts';
import type { Account } from '../host/index.ts';
import { shareUrl } from '../host/share.ts';
import { accountSettings } from './account-settings.ts';
import ShareDialog from './ShareDialog.vue';
import { editorParameters, mount, storySession } from './story-frame.ts';

export default {
  title: 'Editor/Share',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
} satisfies Meta;

type Initial = 'signed-out' | 'shared' | 'badge-stays' | 'preparing' | 'failed';
const render = (initial: Initial) => () => {
  const session = storySession(undefined, {
    environment: {
      host: null,
      browser: { videoFile: 'yes', elementCapture: true },
      account: initial === 'badge-stays' ? [] : EVERYONE_HAS,
    },
  });
  if (initial === 'preparing') session.compileApart = () => new Promise(() => {});
  if (initial === 'failed')
    session.compileApart = async () => {
      throw new Error();
    };
  const share = { id: 'abcdefgh1234', work_id: session.doc.value.id, live: true, badge: true };
  let signedIn = initial !== 'signed-out';
  const account: Account = {
    state: async () => ({ signedIn, features: [] }),
    signIn: async () => {
      signedIn = true;
    },
    signOut: async () => {
      signedIn = false;
    },
    fetch: async () =>
      signedIn
        ? Response.json({ shares: initial === 'signed-out' ? [] : [share] })
        : new Response(null, { status: 401 }),
    shareUrl: id => shareUrl('https://page.test', id),
    openShare: async () => {},
  };
  const login = accountSettings(account);
  return mount(session, () => h(ShareDialog, { account, login }));
};

export const SignedOut: StoryObj = {
  render: render('signed-out'),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await expect(await view.findByRole('button', { name: /sign in with google/i })).toBeEnabled();
  },
};

export const BeforeSharing: StoryObj = {
  render: render('signed-out'),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await userEvent.click(await view.findByRole('button', { name: /sign in with google/i }));
    await expect(await view.findByRole('button', { name: /^share$/i })).toBeEnabled();
    await expect(view.getByText(/search results/)).toBeVisible();
    await expect(view.getByTestId('share-badge')).toBeChecked();
  },
};

export const Shared: StoryObj = {
  render: render('shared'),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await expect(await view.findByLabelText('Share link')).toHaveValue(
      'https://page.test/s/abcdefgh1234',
    );
    await expect(view.getByRole('button', { name: /update share/i })).toBeEnabled();
    await expect(view.getByRole('button', { name: /stop sharing/i })).toBeEnabled();
    await expect(view.getByTestId('share-badge')).toBeEnabled();
  },
};

/** The person's account does not let them hide the badge. */
export const BadgeStays: StoryObj = {
  render: render('badge-stays'),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    const badge = await view.findByTestId('share-badge');
    await expect(badge).toBeChecked();
    await expect(badge).toBeDisabled();
    await expect(view.getByTestId('plan')).toHaveTextContent('Unlimited');
  },
};

export const Preparing: StoryObj = {
  render: render('preparing'),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await userEvent.click(await view.findByRole('button', { name: /update share/i }));
    await expect(await view.findByText(/step 2 of 3.*compiling sound/i)).toBeVisible();
    await expect(view.getByRole('button', { name: /cancel/i })).toBeEnabled();
  },
};

export const Failed: StoryObj = {
  render: render('failed'),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await userEvent.click(await view.findByRole('button', { name: /update share/i }));
    await expect(await view.findByRole('alert')).toHaveTextContent(/sound compiler/i);
    await expect(view.getByRole('button', { name: /update share/i })).toBeEnabled();
  },
};
