import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  LIMIT_MS,
  NotStarted,
  Recorder,
  type RecorderParts,
  type Take,
} from '../../../../src/editor/record/recorder.ts';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(begin?: RecorderParts['begin']) {
  const file = new Blob(['sound']);
  const take: Take = { finish: vi.fn(async () => ({ file, extension: 'wav' as const })) };
  let ended: (says?: string) => void = () => {};
  const parts = {
    begin: vi.fn<RecorderParts['begin']>(
      begin ??
        (async (_choice, end) => {
          ended = end;
          return take;
        }),
    ),
    name: () => 'My Bass',
    save: vi.fn<RecorderParts['save']>().mockResolvedValue('saved'),
    toast: vi.fn(),
    taken: vi.fn<NonNullable<RecorderParts['taken']>>(),
  };
  return {
    recorder: new Recorder(parts),
    parts,
    take,
    file,
    ended: (says?: string) => ended(says),
  };
}
const choice = { target: 'audio' } as const;

describe('a recording', () => {
  it('starts, runs, and saves its file under the name of the work when it is stopped', async () => {
    const { recorder, parts, take, file } = setup();
    expect(recorder.state.value).toEqual({ is: 'idle' });
    const starting = recorder.start(choice);
    expect(recorder.state.value).toEqual({ is: 'starting', target: 'audio' });
    await starting;
    expect(recorder.state.value).toMatchObject({ is: 'recording', target: 'audio', take });
    const stopping = recorder.stop();
    expect(recorder.state.value).toEqual({ is: 'saving', target: 'audio' });
    await stopping;
    expect(parts.save).toHaveBeenCalledExactlyOnceWith('My_Bass.wav', file);
    expect(recorder.state.value).toEqual({ is: 'idle' });
  });

  it('is one at a time', async () => {
    const { recorder, parts } = setup();
    await recorder.start(choice);
    await recorder.start({ target: 'window', mark: true });
    expect(parts.begin).toHaveBeenCalledOnce();
    expect(recorder.state.value).toMatchObject({ is: 'recording', target: 'audio' });
  });

  it.each([
    [choice, 'wav', 'saved'],
    [choice, 'wav', 'canceled'],
    [{ target: 'window', mark: true }, 'mp4', 'saved'],
    [{ target: 'window', mark: false }, 'mp4', 'failed'],
  ] as const)(
    'waits for the final save result for %o (%s, %s)',
    async (what, extension, result) => {
      const { recorder, parts, take, file } = setup();
      vi.mocked(take.finish).mockResolvedValueOnce({ file, extension });
      parts.save.mockImplementationOnce(
        () => new Promise(resolve => setTimeout(() => resolve(result), 120_001)),
      );
      await vi.advanceTimersByTimeAsync(3000);
      await recorder.start(what);
      const since = performance.now();
      await vi.advanceTimersByTimeAsync(2500);
      const saving = recorder.stop();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(parts.save).toHaveBeenCalledExactlyOnceWith(`My_Bass.${extension}`, file);
      expect(recorder.state.value).toEqual({ is: 'saving', target: what.target });
      expect(parts.taken).not.toHaveBeenCalled();
      await recorder.start(choice);
      expect(parts.begin).toHaveBeenCalledOnce();
      await vi.advanceTimersByTimeAsync(1);
      await saving;
      expect(parts.taken).toHaveBeenCalledExactlyOnceWith({
        ...what,
        mark: 'mark' in what ? what.mark : undefined,
        since,
        ms: 2500,
        result,
      });
      expect(parts.toast).not.toHaveBeenCalled();
      expect(recorder.state.value).toEqual({ is: 'idle' });
    },
  );

  it('reports a failed save if the host cannot return a result', async () => {
    const { recorder, parts } = setup();
    parts.save.mockRejectedValueOnce(new Error('Connection lost.'));
    await recorder.start(choice);
    await recorder.stop();
    expect(parts.taken).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ result: 'failed', reason: 'error' }),
    );
    expect(parts.toast).toHaveBeenCalledExactlyOnceWith(
      'error',
      'Could not save the recording: Connection lost.',
    );
    expect(recorder.state.value).toEqual({ is: 'idle' });
  });

  it('lets the person try again after a stalled start and ignores the old stop callback', async () => {
    const { recorder, parts } = setup();
    let late!: (says?: string) => void;
    parts.begin.mockImplementationOnce((_choice, ended) => {
      late = ended;
      return new Promise(() => {});
    });
    const starting = recorder.start(choice);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(recorder.state.value.is).toBe('idle');
    await starting;
    expect(parts.toast).toHaveBeenCalledWith(
      'error',
      expect.stringMatching(/timed out.*try again/i),
    );
    await recorder.start(choice);
    late('Old take');
    expect(recorder.state.value.is).toBe('recording');
    expect(parts.toast).toHaveBeenCalledOnce();
    await recorder.stop();
  });

  it('stops waiting for a stuck save without downloading its late result', async () => {
    const { recorder, parts, take, file } = setup();
    let finish!: () => void;
    vi.mocked(take.finish).mockImplementationOnce(
      () =>
        new Promise(resolve => {
          finish = () => resolve({ file, extension: 'wav' });
        }),
    );
    await recorder.start(choice);
    const saving = recorder.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(recorder.state.value.is).toBe('idle');
    await saving;
    expect(parts.toast).toHaveBeenCalledWith('error', expect.stringMatching(/saving.*timed out/i));
    expect(parts.taken).toHaveBeenCalledWith(expect.objectContaining({ result: 'failed' }));
    await recorder.start(choice);
    finish();
    await vi.advanceTimersByTimeAsync(1);
    expect(parts.save).not.toHaveBeenCalled();
    expect(recorder.state.value.is).toBe('recording');
    await recorder.stop();
    expect(parts.save).toHaveBeenCalledOnce();
  });

  it('says why it did not start, and nothing to the person who declined', async () => {
    const refused = setup(async () => {
      throw new NotStarted('warn', 'den-kit records only its own screen.');
    });
    await refused.recorder.start(choice);
    expect(refused.recorder.state.value).toEqual({ is: 'idle' });
    expect(refused.parts.toast).toHaveBeenCalledExactlyOnceWith(
      'warn',
      'den-kit records only its own screen.',
    );
    const declined = setup(async () => {
      throw new NotStarted('declined');
    });
    await declined.recorder.start(choice);
    expect(declined.recorder.state.value).toEqual({ is: 'idle' });
    expect(declined.parts.toast).not.toHaveBeenCalled();
    const failed = setup(async () => {
      throw new Error('No encoder.');
    });
    await failed.recorder.start(choice);
    expect(failed.parts.toast).toHaveBeenCalledExactlyOnceWith(
      'error',
      'Could not start recording: No encoder.',
    );
  });

  it('saves what it has when it ends by itself, and says why when there is something to say', async () => {
    const { recorder, parts, file, ended } = setup();
    await recorder.start(choice);
    ended('The sound could no longer be recorded.');
    await vi.waitFor(() => expect(recorder.state.value).toEqual({ is: 'idle' }));
    expect(parts.toast).toHaveBeenCalledExactlyOnceWith(
      'warn',
      'The sound could no longer be recorded.',
    );
    expect(parts.save).toHaveBeenCalledExactlyOnceWith('My_Bass.wav', file);
  });

  it('saves what it has when it ended by itself while it was starting', async () => {
    const { recorder, parts, take, file } = setup(async (_choice, ended) => {
      ended('The recording ended early.');
      return take;
    });
    await recorder.start(choice);
    await vi.waitFor(() => expect(recorder.state.value).toEqual({ is: 'idle' }));
    expect(parts.toast).toHaveBeenCalledExactlyOnceWith('warn', 'The recording ended early.');
    expect(parts.save).toHaveBeenCalledExactlyOnceWith('My_Bass.wav', file);
  });

  it('stops at its limit and saves', async () => {
    const { recorder, parts } = setup();
    await recorder.start(choice);
    await vi.advanceTimersByTimeAsync(LIMIT_MS - 1);
    expect(recorder.state.value.is).toBe('recording');
    await vi.advanceTimersByTimeAsync(1);
    expect(parts.save).toHaveBeenCalledOnce();
    expect(parts.toast).toHaveBeenCalledWith('info', expect.stringContaining('10 minutes'));
  });

  it('leaves a later recording alone when the limit of an earlier one passes', async () => {
    const { recorder, parts } = setup();
    await recorder.start(choice);
    await recorder.stop();
    await vi.advanceTimersByTimeAsync(LIMIT_MS / 2);
    await recorder.start(choice);
    await vi.advanceTimersByTimeAsync(LIMIT_MS / 2);
    expect(recorder.state.value.is).toBe('recording');
    expect(parts.save).toHaveBeenCalledOnce();
  });

  it('says so when its file cannot be written, and is ready for the next one', async () => {
    const { recorder, parts, take } = setup();
    vi.mocked(take.finish).mockRejectedValueOnce(new Error('Out of memory.'));
    await recorder.start(choice);
    await recorder.stop();
    expect(parts.toast).toHaveBeenCalledExactlyOnceWith(
      'error',
      'Could not save the recording: Out of memory.',
    );
    expect(recorder.state.value).toEqual({ is: 'idle' });
  });

  it('tells what became of it: saved with how long it ran, or why it did not start or save', async () => {
    const saved = setup();
    await saved.recorder.start({ target: 'window', mark: true });
    const since = performance.now();
    await vi.advanceTimersByTimeAsync(2500);
    await saved.recorder.stop();
    expect(saved.parts.taken).toHaveBeenCalledExactlyOnceWith({
      target: 'window',
      mark: true,
      since,
      ms: 2500,
      result: 'saved',
    });

    const unsaved = setup();
    vi.mocked(unsaved.take.finish).mockRejectedValueOnce(new Error('Out of memory.'));
    await unsaved.recorder.start(choice);
    const unsavedSince = performance.now();
    await unsaved.recorder.stop();
    expect(unsaved.parts.taken).toHaveBeenCalledExactlyOnceWith({
      target: 'audio',
      mark: undefined,
      since: unsavedSince,
      ms: 0,
      result: 'failed',
      reason: 'error',
    });

    const outcomes = [
      [new NotStarted('declined'), { result: 'canceled', reason: 'declined' }],
      [
        new NotStarted('warn', 'den-kit records only its own screen.'),
        { result: 'failed', reason: 'refused' },
      ],
      [new Error('No encoder.'), { result: 'failed', reason: 'error' }],
    ] as const;
    for (const [error, outcome] of outcomes) {
      const { recorder, parts } = setup(async () => {
        throw error;
      });
      await recorder.start({ target: 'window', mark: false });
      expect(parts.taken).toHaveBeenCalledExactlyOnceWith({
        target: 'window',
        mark: false,
        ...outcome,
      });
    }
  });
});
