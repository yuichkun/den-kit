// The feedback form over a work, in a host with accounts.
import type { Meta, StoryObj } from '@storybook/web-components-vite';
import { h } from 'vue';
import { expect, userEvent, waitFor, within } from 'storybook/test';
import type { Account, Picture } from '../host/index.ts';
import { shareUrl } from '../host/share.ts';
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
  const canvas = new OffscreenCanvas(480, 300);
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
  const blob = await canvas.convertToBlob({ type: 'image/jpeg' });
  return {
    data: new Uint8Array(await blob.arrayBuffer()),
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
  /** What the service answers each request with; without it, the first request stays open. */
  answer?: (method: string) => Response;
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
      fetch: async (_path, init) =>
        answer ? answer(init?.method ?? 'GET') : new Promise<Response>(() => {}),
      shareUrl: id => shareUrl('https://page.test', id),
      openShare: async () => {},
    };
    const feedback = new Feedback(session, account, full ? { take: pagePicture } : null);
    const login = accountSettings(account);
    void feedback.open();
    return mount(session, () =>
      feedback.shown.value
        ? h(FeedbackCard, { feedback, login, contact: 'help@example.com' })
        : h('p', { role: 'status' }, 'The form is closed.'),
    );
  };

const write = async (canvasElement: HTMLElement, text: string) => {
  const view = within(canvasElement);
  await userEvent.type(await view.findByLabelText('Your feedback'), text);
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
    const assets = view.getByRole('button', { name: /assets 3 of 7/i });
    await userEvent.click(assets);
    await expect(view.getByRole('button', { name: /used 3/i })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await userEvent.click(view.getByRole('checkbox', { name: /kick 01\.wav/i }));
    await expect(view.getByRole('button', { name: /assets 4 of 7/i })).toBeVisible();
    await expect(view.getByRole('button', { name: /used 3/i })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
    await expect(view.getByRole('button', { name: 'Send' })).toBeEnabled();
  },
};

/** Signed out, signing in stands in Send's place, and the form is there again once it is done. */
export const SignedOut: StoryObj = {
  render: render({ signedIn: false }),
  play: async ({ canvasElement }) => {
    const view = await write(canvasElement, 'A wish.');
    await userEvent.click(await view.findByRole('button', { name: /sign in with google/i }));
    await expect(await view.findByRole('button', { name: 'Send' })).toBeEnabled();
  },
};

/** While it is on its way the form says so, and Cancel leaves the draft as it was. */
export const Sending: StoryObj = {
  render: render({}),
  play: async ({ canvasElement }) => {
    const view = await write(canvasElement, 'A wish.');
    await userEvent.click(await view.findByRole('button', { name: 'Send' }));
    await expect(await view.findByText('Sending…')).toBeVisible();
    await expect(view.getByLabelText('Your feedback')).toBeDisabled();
    await userEvent.click(view.getByRole('button', { name: 'Cancel' }));
    await expect(await view.findByRole('button', { name: 'Send' })).toBeEnabled();
    await expect(view.getByLabelText('Your feedback')).toHaveValue('A wish.');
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

/** Sent: the form closes and the draft is gone. */
export const Sent: StoryObj = {
  render: render({
    answer: method =>
      method === 'PUT'
        ? new Response(null, { status: 204 })
        : Response.json(
            { upload_id: 'abcdefgh1234', feedback: { id: 'abcdefgh1234' } },
            { status: 201 },
          ),
  }),
  play: async ({ canvasElement }) => {
    const view = await write(canvasElement, 'A wish.');
    await userEvent.click(await view.findByRole('button', { name: 'Send' }));
    await waitFor(() => expect(view.getByRole('status')).toHaveTextContent('The form is closed.'));
  },
};
