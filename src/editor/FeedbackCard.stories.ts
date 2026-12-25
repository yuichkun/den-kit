// The feedback form over a work, in a host with accounts.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h } from 'vue';
import { expect, userEvent, within } from 'storybook/test';
import type { Account, Picture } from '../host/index.ts';
import { shareUrl } from '../host/share.ts';
import { pictureBytes } from '../screen/encode.ts';
import { accountSettings } from './account-settings.ts';
import { Feedback } from './feedback.ts';
import FeedbackCard from './FeedbackCard.vue';
import { editorParameters, mount, storySession, withAI } from './story-frame.ts';

export default {
  title: 'Editor/Feedback',
  tags: ['editor', '!autodocs'],
  parameters: editorParameters,
} satisfies Meta;

const SOUNDS = ['Kick 01', 'Kick 02', 'Kick 03', 'Snare 05', 'Hat 02', 'Hat 03', 'Clap 01'];
const hash = (n: number) => `sha256-${String(n).padStart(64, '0')}`;

/** A picture of a page, as a host that takes one gives it. */
async function pagePicture(): Promise<Picture> {
  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 300;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, 480, 300);
  ctx.fillStyle = 'tomato';
  for (const [x, y] of [
    [40, 60],
    [180, 120],
    [320, 80],
  ])
    ctx.fillRect(x!, y!, 100, 60);
  return {
    data: pictureBytes(canvas, 'image/jpeg'),
    mime: 'image/jpeg',
    width: 480,
    height: 300,
    source: 'shell',
  };
}

interface Shown {
  signedIn?: boolean;
  /** The work has sounds, a conversation with the AI and a picture of the page: a host that takes one. */
  full?: boolean;
  /** What the service answers a request with; without it, the request stays open. */
  answer?: () => Response;
}

const render =
  ({ signedIn = true, full = false, answer }: Shown) =>
  () => {
    const session = withAI(storySession());
    if (full) {
      const added = session.commit([
        ...SOUNDS.map((name, n) => ({
          op: 'addAsset' as const,
          asset: {
            id: `assets/${name}.wav`,
            name: `${name}.wav`,
            mime: 'audio/wav',
            bytes: 36_000 + n * 4000,
            hash: hash(n),
          },
        })),
        ...['Kick 03', 'Snare 05', 'Hat 02'].map((name, n) => ({
          op: 'addNode' as const,
          node: {
            id: `sampler${n + 1}`,
            type: 'den.samplePlayer',
            pos: { x: 200 * n, y: 520 },
            config: { sound: `assets/${name}.wav` },
          },
        })),
        // A text file is an asset like the others: it goes only with a check mark.
        { op: 'setProjectFiles' as const, files: { 'assets/notes.json': '{"take":3}' } },
      ]);
      if (!added.ok) throw Error('The story could not make its work.');
      session.conversation.value = 'story';
      session.bridge!.conversation = async () => [
        { who: 'person', text: 'Add three samplers for the drums.' },
        { who: 'ai', text: 'Added Kick, Snare and Hat.' },
        { who: 'person', text: 'The second sampler plays late.' },
        { who: 'ai', text: 'Its release was long. I set it to 5 ms.' },
      ];
    }
    const account: Account = {
      state: async () => ({ signedIn, features: [] }),
      signIn: async () => {
        signedIn = true;
      },
      signOut: async () => {
        signedIn = false;
      },
      fetch: async () => (answer ? answer() : new Promise<Response>(() => {})),
      shareUrl: id => shareUrl('https://page.test', id),
      openShare: async () => {},
    };
    const feedback = new Feedback(session, account, full ? { take: pagePicture } : null);
    const login = accountSettings(account);
    void feedback.open();
    return mount(session, () =>
      feedback.shown.value
        ? h(FeedbackCard, { feedback, login, contact: 'help@example.com' })
        : h('div'),
    );
  };

const write = async (canvasElement: HTMLElement, text: string) => {
  const view = within(canvasElement);
  // The form opens once the page's picture is taken, or after three seconds (feedback.ts). In a busy
  // page Chromium takes one second to encode the picture: as long as a find waits by itself.
  const box = await view.findByLabelText('Your feedback', {}, { timeout: 4000 });
  await userEvent.type(box, text);
  return view;
};

/** The form as it opens in a browser: the work goes with the text, and nothing is written yet. */
export const Empty: StoryObj = {
  render: render({}),
  play: async ({ canvasElement }) => {
    const view = within(canvasElement);
    await expect(await view.findByRole('button', { name: 'Send' })).toBeDisabled();
    await expect(view.getByLabelText('Attach the work')).toBeChecked();
    await expect(view.queryByText('Screenshot')).toBeNull();
    await userEvent.click(view.getByRole('button', { name: /diagnostics included/i }));
    await expect(view.getByLabelText('Diagnostics')).toHaveTextContent('"den_kit"');
  },
};

/** Everything a feedback can carry: the page, the work with the sounds it uses, the AI chat and a file. */
export const Everything: StoryObj = {
  render: render({ full: true }),
  play: async ({ canvasElement }) => {
    const view = await write(
      canvasElement,
      'The second sampler plays late after I change its sound.',
    );
    await expect(await view.findByRole('checkbox', { name: /screenshot/i })).toBeChecked();
    await expect(await view.findByText('2 requests')).toBeVisible();
    await userEvent.upload(
      canvasElement.querySelector<HTMLInputElement>('[data-testid=feedback-file]')!,
      new File(['late'], 'late.txt', { type: 'text/plain' }),
    );
    await expect(view.getByLabelText('Attach late.txt')).toBeChecked();
    const assets = view.getByRole('button', { name: /assets 3 of 8/i });
    await userEvent.click(assets);
    await expect(view.getByRole('button', { name: /used 3/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await userEvent.click(view.getByRole('checkbox', { name: /kick 01\.wav/i }));
    await expect(view.getByRole('button', { name: /assets 4 of 8/i })).toBeVisible();
    await expect(view.getByRole('checkbox', { name: /notes\.json/i })).not.toBeChecked();
    await expect(view.getByRole('button', { name: /used 3/i })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(view.getByRole('button', { name: 'Send' })).toBeEnabled();
  },
};

/** Signed out, signing in stands in Send's place. */
export const SignedOut: StoryObj = {
  render: render({ signedIn: false }),
  play: async ({ canvasElement }) => {
    const view = await write(canvasElement, 'A wish.');
    await expect(await view.findByRole('button', { name: /sign in with google/i })).toBeEnabled();
    await expect(view.getByText('Sending needs an account.')).toBeVisible();
    await expect(view.queryByRole('button', { name: 'Send' })).toBeNull();
  },
};

/** While it is on its way the form says so, and the person can stop it. */
export const Sending: StoryObj = {
  render: render({}),
  play: async ({ canvasElement }) => {
    const view = await write(canvasElement, 'A wish.');
    await userEvent.click(await view.findByRole('button', { name: 'Send' }));
    await expect(await view.findByText('Sending…')).toBeVisible();
    await expect(view.getByLabelText('Your feedback')).toBeDisabled();
    await expect(view.getByRole('button', { name: 'Cancel' })).toBeEnabled();
  },
};

/** What was not sent stays, with what the person can do. */
export const NotSent: StoryObj = {
  render: render({ answer: () => new Response(null, { status: 503 }) }),
  play: async ({ canvasElement }) => {
    const view = await write(canvasElement, 'A wish.');
    await userEvent.click(await view.findByRole('button', { name: 'Send' }));
    await expect(await view.findByRole('alert')).toHaveTextContent(/not taking feedback/i);
    await expect(view.getByLabelText('Your feedback')).toHaveValue('A wish.');
    await expect(view.getByRole('button', { name: 'Send' })).toBeEnabled();
  },
};
