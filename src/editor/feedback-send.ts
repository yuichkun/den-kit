// Sends a feedback through the host's account: the files first, one at a time under an upload
// the service names, then the text and the diagnostics. The service keeps the limits; the ones
// here refuse what it would refuse before anything is sent.
import type { Account } from '../host/index.ts';
import { shareStep } from './share-step.ts';

type Client = Pick<Account, 'fetch'>;

/** The most the service takes: one file, the files of one feedback, the text and the diagnostics. */
export const FEEDBACK_LIMITS = {
  fileBytes: 100 * 1024 * 1024,
  totalBytes: 300 * 1024 * 1024,
  files: 2000,
  /** In UTF-16 code units, as a text field counts them. */
  textLength: 20_000,
  /** As JSON in UTF-8. */
  diagnosticsBytes: 64 * 1024,
  pathLength: 256,
} as const;

const messages: Record<number, string> = {
  0: 'Could not send your feedback. Check your connection and try again.',
  401: 'Sign in to send feedback.',
  413: 'This is too much to send. Attach at most 300 MiB in total, with at most 100 MiB per file.',
  429: 'You have sent as much feedback as one account can send in a day. Try again tomorrow.',
  503: 'den-kit is not taking feedback right now. Your draft stays here.',
};

export class FeedbackError extends Error {
  readonly status: number;
  constructor(
    status: number,
    message = messages[status] ?? 'Could not send your feedback. Try again.',
  ) {
    super(message);
    this.status = status;
  }
}

export interface FeedbackToSend {
  text: string;
  /** What den-kit says about itself and the device, as the form shows it. */
  diagnostics: Record<string, unknown>;
  /** The attached files by path, such as work.denkit or files/kick.wav. */
  files: ReadonlyArray<readonly [path: string, bytes: Uint8Array]>;
  progress?(sent: number, total: number): void;
  signal?: AbortSignal;
}

/** A path the service takes: names joined with "/", none of them empty, "." or "..". */
const isPath = (path: string) =>
  path.length > 0 &&
  path.length <= FEEDBACK_LIMITS.pathLength &&
  path
    .split('/')
    .every(name => name !== '' && name !== '.' && name !== '..' && !/[\p{Cc}\p{Cs}\\]/u.test(name));

/** What is refused before anything is sent, or null. */
export function refusal(feedback: Pick<FeedbackToSend, 'text' | 'diagnostics' | 'files'>) {
  if (!feedback.text.trim()) return new FeedbackError(400, 'Write something to send.');
  if (feedback.text.length > FEEDBACK_LIMITS.textLength)
    return new FeedbackError(
      400,
      `Shorten your text to ${FEEDBACK_LIMITS.textLength.toLocaleString('en')} characters.`,
    );
  let total = 0;
  for (const [path, bytes] of feedback.files) {
    if (!isPath(path))
      return new FeedbackError(
        400,
        'A file name cannot be sent. Rename the file or shorten its name.',
      );
    total += bytes.byteLength;
    if (bytes.byteLength > FEEDBACK_LIMITS.fileBytes) return new FeedbackError(413);
  }
  if (total > FEEDBACK_LIMITS.totalBytes || feedback.files.length > FEEDBACK_LIMITS.files)
    return new FeedbackError(413);
  return null;
}

async function request(account: Client, path: string, init: RequestInit) {
  const { signal, method } = init;
  try {
    return await shareStep(signal, method === 'PUT' ? 300_000 : 30_000, async current => {
      const response = await account.fetch('/v1/feedback' + path, { ...init, signal: current });
      current.throwIfAborted();
      if (!response.ok) throw new FeedbackError(response.status);
      if (method !== 'PUT') return response.json();
      if (response.status !== 204) throw new FeedbackError(0);
    });
  } catch (error) {
    signal?.throwIfAborted();
    if (error instanceof FeedbackError) throw error;
    throw new FeedbackError(0);
  }
}

const isId = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9]{12}$/.test(value);

/**
 * Sends a feedback and gives the ID the service gave it. Every call starts a new upload: the
 * service takes an upload once, so sending what failed again never changes what was sent before.
 */
export async function sendFeedback(account: Client, feedback: FeedbackToSend): Promise<string> {
  const refused = refusal(feedback);
  if (refused) throw refused;
  const { text, diagnostics, files, progress, signal } = feedback;
  // The service counts the diagnostics as it stores them: JSON in UTF-8.
  const json = JSON.stringify(diagnostics);
  if (new TextEncoder().encode(json).byteLength > FEEDBACK_LIMITS.diagnosticsBytes)
    throw new FeedbackError(413);
  const post = (path: string, data?: Record<string, unknown>) =>
    request(account, path, {
      method: 'POST',
      signal,
      ...(data && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) }),
    });
  let upload: string | undefined;
  if (files.length) {
    const started = (await post('/uploads'))?.upload_id;
    if (!isId(started)) throw new FeedbackError(0);
    upload = started;
    let sent = 0;
    progress?.(sent, files.length);
    // One file at a time, to bound the extra memory for copies across the host boundary.
    for (const [path, bytes] of files) {
      const encoded = path.split('/').map(encodeURIComponent).join('/');
      await request(account, `/uploads/${upload}/files/${encoded}`, {
        method: 'PUT',
        body: new Uint8Array(bytes),
        signal,
      });
      sent++;
      progress?.(sent, files.length);
    }
  }
  const result = await post('', { text, diagnostics, ...(upload && { upload_id: upload }) });
  const id = result?.feedback?.id;
  if (!isId(id) || (upload && id !== upload)) throw new FeedbackError(0);
  return id;
}
