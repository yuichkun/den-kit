// A removed Electron frame can leave the caller waiting for a reply that will never arrive.
import { afterEach, expect, it, vi } from 'vite-plus/test';
import { readPublishedPart } from '../../../scripts/desktop-shell.ts';

afterEach(() => {
  vi.useRealTimers();
});

function fixture() {
  vi.useFakeTimers();
  const frame = {
    url: 'http://work.localhost:5123/?part=wave&el=wave1',
    detached: false,
    isDestroyed: () => false,
    executeJavaScript: vi.fn((): Promise<unknown> => new Promise(() => {})),
  };
  const window = { webContents: { mainFrame: { framesInSubtree: [frame] } } };
  const read = () =>
    readPublishedPart(
      { BrowserWindow: { getAllWindows: () => [window] } },
      { element: 'wave1', part: 'wave', port: 5123, deadline: Date.now() + 1000 },
    );
  return { frame, read };
}

it('only reads the specified element and part on the isolated preview origin', async () => {
  const { frame, read } = fixture();
  const correct = frame.url;
  for (const other of [
    correct.replace('work.localhost', '127.0.0.1'),
    correct.replace('5123', '5124'),
    correct.replace('part=wave', 'part=wave2'),
    correct.replace('el=wave1', 'el=wave10'),
  ]) {
    frame.url = other;
    expect(await read()).toBeNull();
  }
  expect(frame.executeJavaScript).not.toHaveBeenCalled();
  frame.url = correct;
  frame.executeJavaScript.mockResolvedValueOnce({ value: '600' });
  expect(await read()).toEqual({ value: '600' });
  expect(vi.getTimerCount()).toBe(0);
});

it('stops waiting for a retired frame without accepting a delayed reply from it', async () => {
  const { frame, read } = fixture();
  const result = read();
  expect(frame.executeJavaScript).toHaveBeenCalledOnce();
  frame.detached = true;
  await vi.advanceTimersByTimeAsync(100);
  expect(await result).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
  frame.detached = false;
  frame.executeJavaScript.mockResolvedValueOnce({ value: 'stale' });
  const late = read();
  frame.detached = true;
  expect(await late).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it('fails on an unresponsive current frame and propagates an evaluation error', async () => {
  const { frame, read } = fixture();
  const timeout = expect(read()).rejects.toThrow('Timed out reading the frame for wave1');
  await vi.advanceTimersByTimeAsync(1000);
  await timeout;
  expect(vi.getTimerCount()).toBe(0);
  frame.executeJavaScript.mockRejectedValueOnce(Error('Cannot read this frame'));
  await expect(read()).rejects.toThrow('Cannot read this frame');
  expect(vi.getTimerCount()).toBe(0);
});
