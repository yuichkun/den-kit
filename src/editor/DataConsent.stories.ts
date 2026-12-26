// den-kit's question about the data it may send (DataConsent.vue) and notices about the account's
// answer (DataNotice.vue), in a host that can send usage data and crash reports.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h } from 'vue';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import type { Consent } from '../host/index.ts';
import DataConsent from './DataConsent.vue';
import DataNotice from './DataNotice.vue';
import { dataChoice, dataConsent } from './data-consent.ts';
import {
  editorParameters,
  mount,
  STORY_INSTALL,
  STORY_LIST,
  STORY_POLICY,
  storyConsent,
  storySession,
} from './story-frame.ts';

export default {
  title: 'Editor/DataConsent',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
} satisfies Meta;

/** The question in a host that can send `kinds`, where one ID stands for `scope`. */
const question = (host: Partial<Pick<Consent, 'kinds' | 'scope'>> = {}): StoryObj => ({
  render: () => {
    const data = dataConsent(storyConsent({ is: 'asking' }, host));
    // Shown while the person has not answered, as App.vue shows it; then the story says what was kept.
    return mount(storySession(), () => {
      if (data.state?.is === 'asking') return h(DataConsent, { data });
      const { usage, crashes } = dataChoice(data.state);
      return h(
        'p',
        `Kept: usage data ${usage ? 'on' : 'off'}, crash reports ${crashes ? 'on' : 'off'}.`,
      );
    });
  },
  play: async ({ canvasElement }) => {
    const dialog = await waitFor(() => {
      const open = canvasElement.querySelector<HTMLDialogElement>('dialog[open]');
      expect(open).not.toBeNull();
      return open!;
    });
    // Nothing is checked, and a key pressed at once checks nothing.
    await expect(document.activeElement).toBe(dialog);
    const boxes = dialog.querySelectorAll<HTMLInputElement>('input[type=checkbox]');
    await expect([...boxes].map(box => box.checked)).toEqual(
      (host.kinds ?? ['usage', 'crashes']).map(() => false),
    );
  },
});

/** The first launch of the desktop app: each kind unchecked until the person checks it. */
export const FirstLaunch: StoryObj = {
  ...question(),
  play: async context => {
    await question().play!(context);
    const view = within(context.canvasElement);
    await expect(view.getByText(/random IDs for this install/)).toBeVisible();
    await expect(view.getByRole('link', { name: 'See everything that is sent' })).toHaveAttribute(
      'href',
      STORY_LIST,
    );
    await expect(view.getByRole('link', { name: 'Privacy policy' })).toHaveAttribute(
      'href',
      STORY_POLICY,
    );
  },
};

/** The browser editor: the ID stands for the browser. */
export const InABrowser: StoryObj = {
  ...question({ scope: 'browser' }),
  play: async context => {
    await question({ scope: 'browser' }).play!(context);
    await expect(
      within(context.canvasElement).getByText(/random IDs for this browser/),
    ).toBeVisible();
  },
};

/** A host with no account service sends no usage data: the question is about crash reports alone. */
export const CrashReportsOnly: StoryObj = question({ kinds: ['crashes'] });

/** Checking a kind and continuing keeps the answer, and the question goes away. */
export const Answered: StoryObj = {
  ...question(),
  play: async context => {
    await question().play!(context);
    const view = within(context.canvasElement);
    await userEvent.click(view.getByTestId('data-consent-usage'));
    await userEvent.click(view.getByRole('button', { name: 'Continue' }));
    await expect(await view.findByText('Kept: usage data on, crash reports off.')).toBeVisible();
  },
};

/** A device that answered no began to send usage data when its person signed in to an account that allows it. */
export const Notice: StoryObj = {
  render: () => {
    const data = dataConsent(
      storyConsent({
        is: 'answered',
        of: 'account',
        usage: { install: STORY_INSTALL },
        crashes: false,
        untold: ['usage'],
      }),
    );
    return mount(
      storySession(),
      () => h(DataNotice, { data, kinds: ['usage'] }),
      'display:block;max-width:440px;padding:24px',
    );
  },
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await expect(
      await view.findByText('den-kit now sends usage data from this device.'),
    ).toBeVisible();
    await expect(view.getByRole('button', { name: 'Open Settings' })).toBeEnabled();
    await expect(view.getByRole('button', { name: 'OK' })).toBeEnabled();
  },
};

/** The person signed out before the account could confirm the new answer. */
export const UnconfirmedChange: StoryObj = {
  render: () => {
    const data = dataConsent(
      storyConsent({
        is: 'answered',
        of: 'device',
        usage: null,
        crashes: false,
        untold: [],
        unconfirmed: true,
      }),
    );
    return mount(
      storySession(),
      () => h(DataNotice, { data, kinds: [] }),
      'display:block;max-width:440px;padding:24px',
    );
  },
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await expect(await view.findByRole('alert')).toHaveTextContent(/check settings.*data/i);
    await expect(view.getByRole('button', { name: 'OK' })).toBeEnabled();
  },
};
