// Sending a feedback through the account: the files first under one upload, then the text and
// the diagnostics, and nothing at all when the service would refuse it.
import { expect, it, vi } from 'vite-plus/test';
import {
  FEEDBACK_LIMITS,
  FeedbackError,
  refusal,
  sendFeedback,
} from '../../../src/editor/feedback-send.ts';
import type { Account } from '../../../src/host/index.ts';

const id = 'z2cd3456789a';
const bytes = new Uint8Array([0, 255, 200, 1]).subarray(1, 3);
const diagnostics = { den_kit: { version: '1.2.3' } };
const started = () => Response.json({ upload_id: id }, { status: 201 });
const kept = (feedback = id) =>
  Response.json({ feedback: { id: feedback, created_at: 1 } }, { status: 201 });
const empty = () => new Response(null, { status: 204 });
const service = () =>
  vi.fn<Account['fetch']>().mockImplementation(async (path, init) => {
    if (path === '/v1/feedback/uploads') return started();
    return init?.method === 'PUT' ? empty() : kept();
  });

it('sends each file under one upload, then the text and the diagnostics with it', async () => {
  const fetch = service();
  const progress = vi.fn();
  const files = [
    ['screenshot.jpg', bytes],
    ['work.denkit', bytes],
    ['files/kick drum+1 #2%.wav', bytes],
  ] as const;
  expect(await sendFeedback({ fetch }, { text: 'It clicks.', diagnostics, files, progress })).toBe(
    id,
  );
  const put = `/v1/feedback/uploads/${id}/files/`;
  expect(fetch.mock.calls.map(([path, init]) => [init?.method, path, init?.body])).toEqual([
    ['POST', '/v1/feedback/uploads', undefined],
    ['PUT', put + 'screenshot.jpg', bytes],
    ['PUT', put + 'work.denkit', bytes],
    ['PUT', put + 'files/kick%20drum%2B1%20%232%25.wav', bytes],
    ['POST', '/v1/feedback', JSON.stringify({ text: 'It clicks.', diagnostics, upload_id: id })],
  ]);
  expect(new Headers(fetch.mock.calls.at(-1)![1]?.headers).get('content-type')).toBe(
    'application/json',
  );
  expect(progress.mock.calls).toEqual([
    [0, 3],
    [1, 3],
    [2, 3],
    [3, 3],
  ]);
});

it('sends a text without files in one request', async () => {
  const fetch = vi.fn<Account['fetch']>().mockResolvedValue(kept('a1b2c3d4e5f6'));
  expect(await sendFeedback({ fetch }, { text: 'A wish.', diagnostics, files: [] })).toBe(
    'a1b2c3d4e5f6',
  );
  expect(fetch.mock.calls.map(([path, init]) => [init?.method, path, init?.body])).toEqual([
    ['POST', '/v1/feedback', JSON.stringify({ text: 'A wish.', diagnostics })],
  ]);
});

it('sends nothing that the service would refuse', async () => {
  const fetch = vi.fn<Account['fetch']>();
  const large = { byteLength: FEEDBACK_LIMITS.fileBytes + 1 } as Uint8Array;
  const third = { byteLength: FEEDBACK_LIMITS.totalBytes / 3 } as Uint8Array;
  const refused: Array<[Parameters<typeof refusal>[0], number]> = [
    [{ text: ' \n ', diagnostics, files: [] }, 400],
    [{ text: 'a'.repeat(FEEDBACK_LIMITS.textLength + 1), diagnostics, files: [] }, 400],
    [{ text: 'a', diagnostics, files: [['files/../work.denkit', bytes]] }, 400],
    [{ text: 'a', diagnostics, files: [['files//kick.wav', bytes]] }, 400],
    [{ text: 'a', diagnostics, files: [['files\\kick.wav', bytes]] }, 400],
    [{ text: 'a', diagnostics, files: [['files/' + 'k'.repeat(251), bytes]] }, 400],
    [{ text: 'a', diagnostics, files: [['work.denkit', large]] }, 413],
    [
      {
        text: 'a',
        diagnostics,
        files: [
          ['files/a', third],
          ['files/b', third],
          ['files/c', third],
          ['files/d', bytes],
        ],
      },
      413,
    ],
    [{ text: 'a', diagnostics: { state: 'é'.repeat(40_000) }, files: [] }, 413],
  ];
  for (const [feedback, status] of refused)
    await expect(sendFeedback({ fetch }, feedback)).rejects.toMatchObject({ status });
  expect(fetch).not.toHaveBeenCalled();
  expect(refusal({ text: 'a'.repeat(FEEDBACK_LIMITS.textLength), diagnostics, files: [] })).toBe(
    null,
  );
});

it('says what the person can do when the service does not take it', async () => {
  const told: Array<[Response | Error, number, RegExp]> = [
    [new Response(null, { status: 401 }), 401, /sign in/i],
    [new Response(null, { status: 413 }), 413, /too much/i],
    [new Response(null, { status: 429 }), 429, /tomorrow/i],
    [new Response(null, { status: 503 }), 503, /not taking feedback/i],
    [new Response(null, { status: 500 }), 500, /try again/i],
    [new TypeError('Failed to fetch'), 0, /connection/i],
    // An answer that is not the service's: without the ID of the feedback, it is not known to be kept.
    [Response.json({ feedback: {} }, { status: 201 }), 0, /connection/i],
  ];
  for (const [answer, status, message] of told) {
    const fetch = vi.fn<Account['fetch']>();
    if (answer instanceof Error) fetch.mockRejectedValue(answer);
    else fetch.mockResolvedValue(answer);
    const error = await sendFeedback({ fetch }, { text: 'a', diagnostics, files: [] }).catch(
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(FeedbackError);
    expect(error).toMatchObject({ status, message: expect.stringMatching(message) });
  }
});

it('stops at the file that fails and never sends the text of an upload that is not whole', async () => {
  const fetch = vi.fn<Account['fetch']>().mockImplementation(async (path, init) => {
    if (path === '/v1/feedback/uploads') return started();
    return init?.method === 'PUT' && path.endsWith('b.wav')
      ? new Response(null, { status: 413 })
      : empty();
  });
  const files = ['a.wav', 'b.wav', 'c.wav'].map(name => [`files/${name}`, bytes] as const);
  await expect(sendFeedback({ fetch }, { text: 'a', diagnostics, files })).rejects.toMatchObject({
    status: 413,
  });
  expect(fetch.mock.calls.map(([path]) => path.split('/').at(-1))).toEqual([
    'uploads',
    'a.wav',
    'b.wav',
  ]);
});

it('does not take a feedback under another ID than its upload as sent', async () => {
  const fetch = vi.fn<Account['fetch']>().mockImplementation(async (path, init) => {
    if (path === '/v1/feedback/uploads') return started();
    return init?.method === 'PUT' ? empty() : kept('a1b2c3d4e5f6');
  });
  await expect(
    sendFeedback({ fetch }, { text: 'a', diagnostics, files: [['work.denkit', bytes]] }),
  ).rejects.toMatchObject({ status: 0 });
});

it('stops when the person cancels, without another request', async () => {
  const controller = new AbortController();
  const fetch = vi.fn<Account['fetch']>().mockImplementation(async (path, init) => {
    if (path === '/v1/feedback/uploads') return started();
    controller.abort();
    init?.signal?.throwIfAborted();
    return empty();
  });
  await expect(
    sendFeedback(
      { fetch },
      {
        text: 'a',
        diagnostics,
        files: [
          ['files/a.wav', bytes],
          ['files/b.wav', bytes],
        ],
        signal: controller.signal,
      },
    ),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).toHaveBeenCalledTimes(2);
});
