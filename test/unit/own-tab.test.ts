// A video of den-kit's own tab in a browser (web/own-tab.ts): what the person shared is taken only when it is
// den-kit's own tab.
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { ownTab } from '../../web/own-tab.ts';

afterEach(() => vi.unstubAllGlobals());

/**
 * A browser whose dialog shares a tab. `handle` says what the shared tab's capture handle is: den-kit's own,
 * another tab's, or none; `undefined` is a browser that reports no capture handles at all.
 */
function browser(handle: 'own' | 'another' | 'none' | undefined, displaySurface = 'browser') {
  let set = '';
  const track = {
    stop: vi.fn(),
    getSettings: () => ({ displaySurface }),
    ...(handle === undefined
      ? {}
      : {
          getCaptureHandle: () =>
            handle === 'none' ? null : { handle: handle === 'own' ? set : 'another-tab' },
        }),
  };
  const getDisplayMedia = vi.fn(async () => ({ getVideoTracks: () => [track] }));
  vi.stubGlobal('navigator', {
    mediaDevices: {
      getDisplayMedia,
      setCaptureHandleConfig: (config: { handle: string }) => (set = config.handle),
    },
  });
  return { track, getDisplayMedia };
}

describe("a video of den-kit's own tab", () => {
  it('is taken when the shared tab carries the handle den-kit set', async () => {
    const { track, getDisplayMedia } = browser('own');
    expect(await ownTab({ frameRate: 30 })).toMatchObject({ is: 'shared', track });
    expect(getDisplayMedia).toHaveBeenCalledWith(
      expect.objectContaining({ video: { frameRate: 30 }, audio: false, preferCurrentTab: true }),
    );
    expect(track.stop).not.toHaveBeenCalled();
  });

  it.each(['another', 'none'] as const)(
    'is let go of when the shared tab carries %s handle',
    async handle => {
      const { track } = browser(handle);
      expect(await ownTab({})).toEqual({ is: 'other' });
      expect(track.stop).toHaveBeenCalledOnce();
    },
  );

  it('is a tab, and nothing more can be told, in a browser that reports no handles', async () => {
    browser(undefined);
    expect((await ownTab({})).is).toBe('shared');
    const { track } = browser(undefined, 'monitor');
    expect(await ownTab({})).toEqual({ is: 'other' });
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it('says that the person declined, that the browser failed, or that it shared no picture', async () => {
    const asked = (getDisplayMedia: () => Promise<unknown>) => {
      vi.stubGlobal('navigator', { mediaDevices: { getDisplayMedia } });
      return ownTab({});
    };
    const declined = Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' });
    expect(await asked(async () => Promise.reject(declined))).toEqual({ is: 'declined' });
    const failed = new Error('No capture.');
    expect(await asked(async () => Promise.reject(failed))).toEqual({ is: 'error', error: failed });
    expect(await asked(async () => ({ getVideoTracks: () => [] }))).toEqual({ is: 'empty' });
  });
});
