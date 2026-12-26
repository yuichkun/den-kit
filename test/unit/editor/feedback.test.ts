// The feedback draft and what goes with it: which of the work's assets, how large it is, where
// the form is, and what is sent.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { unzipSync } from 'fflate';
import {
  addedNames,
  chosenAssets,
  DEFAULT_ASSET_BYTES,
  defaultChoice,
  Feedback,
  sendableAssets,
  usedAssets,
  workBytes,
  workToSend,
} from '../../../src/editor/feedback.ts';
import { KitSession } from '../../../src/editor/session.ts';
import type { Account, ConversationLine, Host, Picture } from '../../../src/host/index.ts';
import { catalog } from '../../../src/sound/blocks/index.ts';
import type { Intent } from '../../../src/work/ops.ts';
import { starter } from '../../../src/work/starters.ts';
import { readWorkFile, writeWorkFile } from '../../../src/work/work-file.ts';

const MB = 1024 * 1024;
const hash = (n: number) => `sha256-${String(n).padStart(64, '0')}`;
const sound = (name: string, n: number, bytes = 40_000): Intent => ({
  op: 'addAsset',
  asset: { id: `assets/${name}.wav`, name: `${name}.wav`, mime: 'audio/wav', bytes, hash: hash(n) },
});
const sampler = (id: string, name: string): Intent => ({
  op: 'addNode',
  node: { id, type: 'den.samplePlayer', config: { sound: `assets/${name}.wav` } },
});

function makeSession(intents: Intent[] = [], host?: Host) {
  const session = new KitSession({
    host,
    storage: null,
    createWorker: () =>
      ({
        postMessage() {},
        terminate() {},
        onmessage: null,
        onerror: null,
        onmessageerror: null,
      }) as never,
    engine: { setParam() {}, setAssets() {}, unload() {}, running: false, ctx: null } as never,
  });
  session.replace(starter('bass', catalog), 'Bass', false);
  if (intents.length) {
    const made = session.commit(intents);
    if (!made.ok) throw made.error;
  }
  return session;
}

const picture: Picture = {
  data: new Uint8Array([0xff, 0xd8, 0xff]),
  mime: 'image/jpeg',
  width: 4,
  height: 2,
  source: 'shell',
};

/** An account whose service keeps what it is sent. */
function service(answer?: (path: string, init?: RequestInit) => Response | undefined) {
  const id = 'z2cd3456789a';
  const fetch = vi.fn<Account['fetch']>().mockImplementation(async (path, init) => {
    const own = answer?.(path, init);
    if (own) return own;
    if (path === '/v1/feedback/uploads') return Response.json({ upload_id: id }, { status: 201 });
    if (init?.method === 'PUT') return new Response(null, { status: 204 });
    return Response.json({ feedback: { id, created_at: 1 } }, { status: 201 });
  });
  const account = { fetch } as unknown as Account;
  return { account, fetch };
}
const sent = (fetch: ReturnType<typeof service>['fetch']) =>
  fetch.mock.calls.filter(([, init]) => init?.method === 'PUT').map(([path]) => path);

beforeEach(() => {
  vi.stubGlobal('window', { innerWidth: 1280, innerHeight: 800 });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe('the assets that go with the work', () => {
  const sounds = [sound('Kick 01', 1), sound('Kick 02', 2), sound('Snare 05', 3)];

  it('are the ones the work uses, until the person chooses', () => {
    const { doc } = makeSession([...sounds, sampler('s1', 'Kick 02')]);
    expect(sendableAssets(doc.value).map(asset => asset.id)).toEqual([
      'assets/Kick 01.wav',
      'assets/Kick 02.wav',
      'assets/Snare 05.wav',
    ]);
    expect([...usedAssets(doc.value)]).toEqual(['assets/Kick 02.wav']);
    expect(defaultChoice(doc.value)).toEqual({ is: 'used' });
    expect([...chosenAssets(doc.value, { is: 'all' })]).toHaveLength(3);
    expect([...chosenAssets(doc.value, { is: 'none' })]).toEqual([]);
    // An asset the work no longer has is not sent, whatever was picked.
    const paths = new Set(['assets/Snare 05.wav', 'assets/Gone.wav']);
    expect([...chosenAssets(doc.value, { is: 'some', paths })]).toEqual(['assets/Snare 05.wav']);
  });

  it('are left out unasked when what the work needs is more than 10 MB', () => {
    const large = makeSession([
      sound('Loop', 1, DEFAULT_ASSET_BYTES + 1),
      sound('Kick 01', 2),
      sampler('s1', 'Loop'),
    ]);
    expect(defaultChoice(large.doc.value)).toEqual({ is: 'none' });
    const fits = makeSession([
      sound('Loop', 1, DEFAULT_ASSET_BYTES),
      sound('Kick 01', 2),
      sampler('s1', 'Loop'),
    ]);
    expect(defaultChoice(fits.doc.value)).toEqual({ is: 'used' });
  });

  it('are all of them for a work with code of its own, which may read any', () => {
    const session = makeSession([
      ...sounds,
      { op: 'setProjectFiles', files: { 'src/parts/reels.ts': 'export default {};\n' } },
    ]);
    expect(defaultChoice(session.doc.value)).toEqual({ is: 'all' });
  });

  it('count toward the size of the work only when they go', () => {
    const { doc } = makeSession([...sounds, sampler('s1', 'Kick 02')]);
    const none = workBytes(doc.value, new Set());
    expect(workBytes(doc.value, usedAssets(doc.value))).toBe(none + 40_000);
    expect(workBytes(doc.value, chosenAssets(doc.value, { is: 'all' }))).toBe(none + 120_000);
  });

  it('count once when two of them hold the same contents, as the work file carries them once', () => {
    const { doc } = makeSession([sound('Take', 1, 60 * MB), sound('Take again', 1, 60 * MB)]);
    const all = chosenAssets(doc.value, { is: 'all' });
    expect(all.size).toBe(2);
    expect(workBytes(doc.value, all) - workBytes(doc.value, new Set())).toBe(60 * MB);
  });

  it('are the files the person added, text ones too, and not the ones den-kit ships', () => {
    const { doc } = makeSession([
      sound('Kick 01', 1),
      { op: 'setProjectFiles', files: { 'assets/notes.json': '{"take":3}' } },
      {
        op: 'addAsset',
        asset: {
          id: 'assets/knob.svg',
          name: 'knob.svg',
          mime: 'image/svg+xml',
          bytes: 6649,
          url: '/showcase/brass-knob.svg',
        },
      },
    ]);
    expect(sendableAssets(doc.value).map(asset => [asset.id, asset.bytes])).toEqual([
      ['assets/Kick 01.wav', 40_000],
      ['assets/notes.json', 10],
    ]);
    const all = chosenAssets(doc.value, { is: 'all' });
    expect(workBytes(doc.value, all) - workBytes(doc.value, new Set())).toBe(40_010);
  });

  it('are left out of the work that is sent, record and contents, unless they go', async () => {
    const { doc } = makeSession([
      sound('Kick 01', 1, 4),
      sound('Kick 02', 2, 4),
      sampler('s1', 'Kick 02'),
      {
        op: 'setProjectFiles',
        files: {
          'assets/notes.json': '{"take":3}',
          'assets/private.json': '{"plan":"b"}',
          'src/parts/reels.ts': 'export default {};\n',
        },
      },
      {
        op: 'addAsset',
        asset: {
          id: 'assets/knob.svg',
          name: 'knob.svg',
          mime: 'image/svg+xml',
          bytes: 6649,
          url: '/showcase/brass-knob.svg',
        },
      },
    ]);
    const sent = workToSend(doc.value, new Set(['assets/Kick 02.wav', 'assets/notes.json']));
    // The project's files and den-kit's own asset stay: only the person's assets are theirs to leave out.
    expect(Object.keys(sent.files).sort()).toEqual([
      'assets/Kick 02.wav',
      'assets/knob.svg',
      'assets/notes.json',
      'src/parts/reels.ts',
    ]);
    expect(doc.value.files['assets/private.json']).toBeDefined();
    const asked: string[] = [];
    const written = await writeWorkFile(sent, async hash => {
      asked.push(hash);
      return new Uint8Array(4);
    });
    expect(asked).toEqual([hash(2)]);
    expect(new TextDecoder().decode(written.bytes)).not.toContain('plan');
    // What is left out does not keep the work from opening: it opens without those files.
    const read = await readWorkFile(written.bytes, catalog);
    if (!read.ok) throw Error(read.error);
    expect(read.doc.nodes.s1!.config.sound).toBe('assets/Kick 02.wav');
    expect(Object.keys(read.doc.files)).not.toContain('assets/private.json');
    // Also without a sound that a module uses: the module is there, and its sound is not.
    const bare = await writeWorkFile(workToSend(doc.value, new Set()), async () => null);
    const opened = await readWorkFile(bare.bytes, catalog);
    if (!opened.ok) throw Error(opened.error);
    expect(opened.doc.nodes.s1).toBeDefined();
    expect(Object.keys(opened.doc.files).sort()).toEqual(['assets/knob.svg', 'src/parts/reels.ts']);
  });
});

it('names added files as they are sent, and tells same names apart', () => {
  const file = (name: string) => new File(['x'], name);
  expect(addedNames(['kick.wav', 'notes', 'kick.wav', 'kick.wav', 'notes'].map(file))).toEqual([
    'kick.wav',
    'notes',
    'kick 2.wav',
    'kick 3.wav',
    'notes 2',
  ]);
});

describe('the form', () => {
  it('takes the picture of the page before it shows, and the keyboard only for the person', async () => {
    const session = makeSession();
    let take!: (picture: Picture) => void;
    const feedback = new Feedback(session, service().account, {
      take: () => new Promise<Picture>(resolve => (take = resolve)),
    });
    const opened = feedback.open();
    expect(feedback.state.value).toEqual({ is: 'opening' });
    expect(feedback.shown.value).toBe(null);
    take(picture);
    await opened;
    expect(feedback.state.value).toEqual({ is: 'writing', screenshot: picture, byPerson: true });
    expect(feedback.attached('screenshot')).toBe(true);
    feedback.close();
    expect(feedback.screenshot.value).toBe(null);
    expect(feedback.attached('screenshot')).toBe(false);
  });

  it('stays closed when it is closed while the picture is taken', async () => {
    let take!: (picture: Picture) => void;
    const feedback = new Feedback(makeSession(), service().account, {
      take: () => new Promise<Picture>(resolve => (take = resolve)),
    });
    const opened = feedback.open();
    feedback.close();
    take(picture);
    await opened;
    expect(feedback.state.value).toEqual({ is: 'closed' });
  });

  it('opens without a picture where the host takes none, or cannot take it now', async () => {
    const without = new Feedback(makeSession(), service().account, null);
    await without.open();
    expect(without.state.value).toEqual({ is: 'writing', screenshot: null, byPerson: true });
    const failing = new Feedback(makeSession(), service().account, {
      take: async () => {
        throw Error('The window is gone.');
      },
    });
    await failing.open();
    expect(failing.screenshot.value).toBe(null);
  });

  it('does not offer the AI an empty draft while the saved text is loading', async () => {
    let restore!: (text: string) => void;
    const saved = new Promise<string>(resolve => (restore = resolve));
    const { account } = service();
    const storage = {
      read: async (key: string) => (key === 'den-kit:feedback-draft' ? saved : null),
      write: vi.fn().mockResolvedValue(undefined),
    };
    const feedback = makeSession([], { storage, account } as unknown as Host).feedback!;
    expect(feedback.read()).toBeNull();
    restore('A note sticks.');
    await vi.waitFor(() => expect(feedback.read()).toBe('A note sticks.'));
  });

  it('offers the draft to the AI after a failed read once the person saves their text', async () => {
    const { account } = service();
    const storage = {
      read: async (key: string) => {
        if (key === 'den-kit:feedback-draft') throw Error('Read failed');
        return null;
      },
      write: vi.fn().mockResolvedValue(undefined),
    };
    const feedback = makeSession([], { storage, account } as unknown as Host).feedback!;
    await feedback.open();
    expect(feedback.read()).toBeNull();
    feedback.text.value = 'A note sticks.';
    feedback.keep();
    await vi.waitFor(() => expect(feedback.read()).toBe('A note sticks.'));
  });

  it('opens with what the AI wrote, leaves the keyboard alone, and gives the AI the draft back', async () => {
    const feedback = new Feedback(makeSession(), service().account, null);
    expect(feedback.read()).toBe('');
    feedback.write('The delay clicks when I turn Time.');
    await vi.waitFor(() =>
      expect(feedback.shown.value).toEqual({ screenshot: null, byPerson: false }),
    );
    expect(feedback.read()).toBe('The delay clicks when I turn Time.');
    feedback.write('x'.repeat(30_000));
    expect(feedback.text.value).toHaveLength(20_000);
  });

  it('shows the conversation the work has now, not one that was still being read', async () => {
    const session = makeSession();
    const reads = new Map<string, (lines: ConversationLine[]) => void>();
    session.bridge = {
      state: { value: { connection: 'offline', detail: '' } },
      conversation: (thread: string) =>
        new Promise<ConversationLine[]>(resolve => reads.set(thread, resolve)),
    } as never;
    session.conversation.value = 'first';
    const feedback = new Feedback(session, service().account, null);
    await feedback.open();
    await vi.waitFor(() => expect(reads.has('first')).toBe(true));
    // The runtime moves the work to another conversation while the first is still being read.
    session.conversation.value = 'second';
    await vi.waitFor(() => expect(reads.has('second')).toBe(true));
    reads.get('second')!([{ who: 'person', text: 'Now.' }]);
    await vi.waitFor(() => expect(feedback.requests.value).toBe(1));
    reads.get('first')!([
      { who: 'person', text: 'Before.' },
      { who: 'person', text: 'Before that.' },
    ]);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(feedback.chat.value).toEqual([{ who: 'person', text: 'Now.' }]);
  });

  it('keeps what the person chose when it closes, and their picked assets only for that work', async () => {
    const session = makeSession([
      sound('Kick 01', 1),
      sound('Kick 02', 2),
      sampler('s1', 'Kick 02'),
    ]);
    const feedback = new Feedback(session, service().account, null);
    await feedback.open();
    feedback.toggle('work', false);
    feedback.pick('assets/Kick 01.wav', true);
    expect(feedback.choosing.value.is).toBe('some');
    expect([...feedback.chosen.value].sort()).toEqual(['assets/Kick 01.wav', 'assets/Kick 02.wav']);
    feedback.close();
    await feedback.open();
    expect(feedback.attached('work')).toBe(false);
    expect(feedback.chosen.value.size).toBe(2);
    session.replace(starter('pad', catalog), 'Pad', false);
    await vi.waitFor(() => expect(feedback.choice.value).toBe(null));
  });
});

describe('sending', () => {
  it('sends the page, the work with the chosen assets and the added files, then closes with thanks', async () => {
    const session = makeSession([
      sound('Kick 01', 1),
      sound('Kick 02', 2),
      sampler('s1', 'Kick 02'),
    ]);
    const read = vi
      .spyOn(session.assets, 'bytes')
      .mockImplementation(async () => new Uint8Array(40_000));
    const { account, fetch } = service();
    const feedback = new Feedback(session, account, { take: async () => picture });
    await feedback.open();
    feedback.text.value = 'The sampler plays late.';
    feedback.add([new File(['a'], 'late.txt'), new File(['b'], 'late.txt')]);
    expect(feedback.canSend.value).toBe(true);
    await feedback.send();

    expect(sent(fetch).map(path => decodeURIComponent(path.split('/files/')[1]!))).toEqual([
      'screenshot.jpg',
      'work.denkit',
      'files/late.txt',
      'files/late 2.txt',
    ]);
    // The work file carries the asset the work uses, and not the one it does not.
    expect(read.mock.calls.map(([asked]) => asked)).toEqual([hash(2)]);
    const work = unzipSync(
      fetch.mock.calls.find(([path]) => path.endsWith('/work.denkit'))![1]!.body as Uint8Array,
    );
    expect(Object.keys(work).filter(name => name.includes('sha256-'))).toEqual([
      `contents/${hash(2)}`,
    ]);
    const record = JSON.parse(new TextDecoder().decode(work['work.json']));
    expect(Object.keys(record.document.files)).toEqual(['assets/Kick 02.wav']);
    const last = JSON.parse(fetch.mock.calls.at(-1)![1]!.body as string);
    expect(last.text).toBe('The sampler plays late.');
    expect(last.diagnostics.state).toMatchObject({ view: 'sound' });
    expect(last.diagnostics.device).toMatchObject({ window: [1280, 800] });

    expect(feedback.state.value).toEqual({ is: 'closed' });
    expect(feedback.text.value).toBe('');
    expect(feedback.files.value).toEqual([]);
    expect(session.toasts.value.at(-1)).toMatchObject({ text: 'Feedback sent. Thank you.' });
  });

  it('sends only the text and the diagnostics when the person takes every check mark off', async () => {
    const { account, fetch } = service();
    const feedback = new Feedback(makeSession(), account, { take: async () => picture });
    await feedback.open();
    feedback.text.value = 'A wish.';
    feedback.toggle('screenshot', false);
    feedback.toggle('work', false);
    await feedback.send();
    expect(fetch.mock.calls.map(([path]) => path)).toEqual(['/v1/feedback']);
  });

  it('needs a text, and what the service would take', async () => {
    const { account, fetch } = service();
    const feedback = new Feedback(makeSession(), account, null);
    await feedback.open();
    expect(feedback.canSend.value).toBe(false);
    feedback.text.value = '  ';
    expect(feedback.canSend.value).toBe(false);
    feedback.text.value = 'A wish.';
    expect(feedback.canSend.value).toBe(true);
    const large = Object.assign(new File(['x'], 'take.wav'), {});
    Object.defineProperty(large, 'size', { value: 100 * MB + 1 });
    feedback.add([large]);
    expect(feedback.problem.value).toMatch(/larger than 100 MB/);
    expect(feedback.canSend.value).toBe(false);
    await feedback.send();
    expect(fetch).not.toHaveBeenCalled();
    feedback.remove(0);
    expect(feedback.problem.value).toBe('');
  });

  it('keeps the draft and says why when it is not sent, and offers the sign-in when that is why', async () => {
    let status = 503;
    const { account } = service(() => new Response(null, { status }));
    const feedback = new Feedback(makeSession(), account, null);
    await feedback.open();
    feedback.text.value = 'A wish.';
    feedback.toggle('work', false);
    const sending = feedback.send();
    expect(feedback.read()).toBeNull();
    await sending;
    expect(feedback.read()).toBe('A wish.');
    expect(feedback.state.value).toMatchObject({
      is: 'failed',
      text: expect.stringMatching(/not taking feedback/),
      signedOut: false,
    });
    expect(feedback.text.value).toBe('A wish.');
    status = 401;
    await feedback.send();
    expect(feedback.state.value).toMatchObject({ is: 'failed', signedOut: true });
    // Another failure stays when the person signs in; the one for want of it goes.
    feedback.signedIn();
    expect(feedback.state.value).toMatchObject({ is: 'writing' });
  });

  it('stops when the person cancels, and leaves the form as it was', async () => {
    let asked!: () => void;
    const asking = new Promise<void>(resolve => (asked = resolve));
    const { account } = service((_path, init) => {
      asked();
      // The request stays open until it is stopped.
      return new Promise<Response>((_, reject) =>
        init!.signal!.addEventListener('abort', () => reject(init!.signal!.reason)),
      ) as never;
    });
    const session = makeSession();
    const feedback = new Feedback(session, account, null);
    await feedback.open();
    feedback.text.value = 'A wish.';
    const sending = feedback.send();
    await asking;
    expect(feedback.state.value.is).toBe('sending');
    feedback.cancel();
    await sending;
    expect(feedback.state.value).toMatchObject({ is: 'writing' });
    expect(feedback.text.value).toBe('A wish.');
    expect(session.toasts.value).toEqual([]);
  });

  it('sends the work, its chat and the diagnostics as they were when Send was pressed', async () => {
    const session = makeSession([sound('Kick 02', 2), sampler('s1', 'Kick 02')]);
    let give!: (bytes: Uint8Array) => void;
    const reading = new Promise<Uint8Array>(resolve => (give = resolve));
    vi.spyOn(session.assets, 'bytes').mockImplementation(() => reading);
    const { account, fetch } = service();
    const feedback = new Feedback(session, account, null);
    await feedback.open();
    feedback.text.value = 'The sampler plays late.';
    feedback.chat.value = [{ who: 'person', text: 'Add a sampler.' }];
    const sending = feedback.send();
    // The form leaves the editor in use: the person opens another work while the files are read.
    session.replace(starter('pad', catalog), 'Pad', false);
    session.seeing.value = { view: 'ui', edit: true, full: false };
    await vi.waitFor(() => expect(feedback.chat.value).toEqual([]));
    give(new Uint8Array(40_000));
    await sending;

    const body = (name: string) =>
      fetch.mock.calls.find(([path]) => path.endsWith(name))![1]!.body as Uint8Array;
    const record = JSON.parse(
      new TextDecoder().decode(unzipSync(body('/work.denkit'))['work.json']),
    );
    expect(record.document.name).toBe('Bass');
    expect(JSON.parse(new TextDecoder().decode(body('/ai-chat.json'))).messages).toEqual([
      { who: 'person', text: 'Add a sampler.' },
    ]);
    const last = JSON.parse(fetch.mock.calls.at(-1)![1]!.body as string);
    expect(last.diagnostics.state.view).toBe('sound');
  });

  it('keeps a draft that differs from the text that was sent', async () => {
    let release!: () => void;
    const held = new Promise<void>(resolve => (release = resolve));
    const { account, fetch } = service();
    fetch.mockImplementationOnce(async () => {
      await held;
      return Response.json({ feedback: { id: 'z2cd3456789a', created_at: 1 } }, { status: 201 });
    });
    const feedback = new Feedback(makeSession(), account, null);
    await feedback.open();
    feedback.text.value = 'A wish.';
    feedback.toggle('work', false);
    const sending = feedback.send();
    feedback.write('Another wish.');
    release();
    await sending;
    expect(feedback.state.value).toEqual({ is: 'closed' });
    expect(feedback.text.value).toBe('Another wish.');
  });
});
