// v4 boots with a work's storage key. It must never send a license key or
// fall back to the old authorization handshake, even after a failure.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  bootBrowserPod,
  BrowserPodHost,
  diskKey,
  requireBrowserFeatures,
} from '../../../desktop/page/browserpod.ts';

const pod = vi.hoisted(() => ({
  boot: vi.fn(),
  createFetchNetwork: vi.fn(),
  opinionatedFetch: vi.fn(),
}));
vi.mock('@leaningtech/browserpod', () => ({ BrowserPod: pod }));

beforeEach(() => {
  vi.stubGlobal('crossOriginIsolated', true);
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('WebAssembly', { Memory: { prototype: { toResizableBuffer() {} } } });
  vi.stubGlobal('WebSocket', vi.fn());
  vi.spyOn(BrowserPodHost.prototype, 'init').mockResolvedValue(undefined);
  pod.createFetchNetwork.mockResolvedValue('gated');
  pod.boot.mockResolvedValue({});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
});

describe('keyless project startup', () => {
  it('starts on a work-specific disk with a closed network and no app key', async () => {
    const host = await bootBrowserPod({ work: 'afterimage' });
    expect(host.kind).toBe('browserpod');
    expect(pod.boot.mock.calls).toEqual([
      [{ network: 'gated', storageKey: diskKey('afterimage') }],
    ]);
    expect(diskKey('afterimage')).not.toBe(diskKey('bass'));
    const gate = pod.createFetchNetwork.mock.calls[0]![0].fetch;
    expect((await gate('https://registry.npmjs.org/three', {})).status).toBe(403);
    expect(pod.opinionatedFetch).not.toHaveBeenCalled();
    expect(WebSocket).not.toHaveBeenCalled();
  });
  it.each(['HTTP 401', 'HTTP 403', 'Network error', 'Connection timed out'])(
    'keeps %s distinct and never probes a license endpoint',
    async detail => {
      pod.boot.mockRejectedValueOnce(Error(detail));
      await expect(bootBrowserPod({ work: 'song' })).rejects.toThrow(detail);
      expect(WebSocket).not.toHaveBeenCalled();
      expect(BrowserPodHost.prototype.init).not.toHaveBeenCalled();
    },
  );
  it('explains missing browser features before loading the runtime', async () => {
    vi.stubGlobal('WebAssembly', {});
    await expect(requireBrowserFeatures()).rejects.toThrow(/resizable WebAssembly/);
    expect(pod.boot).not.toHaveBeenCalled();
  });
  it('keeps a project closed if it cannot check ownership of the disk', async () => {
    const request = vi.fn().mockRejectedValue(new Error('Locks unavailable'));
    vi.stubGlobal('navigator', { locks: { request } });
    await expect(bootBrowserPod({ work: 'song' })).rejects.toThrow(/another window/);
    expect(pod.boot).not.toHaveBeenCalled();
  });
  it('does not open a disk held by another window', async () => {
    const request = vi.fn(async (_key, _options, callback) => callback(null));
    vi.stubGlobal('navigator', { locks: { request } });
    await expect(bootBrowserPod({ work: 'song' })).rejects.toThrow(/another window/);
    expect(request).toHaveBeenCalledWith(
      'den-kit:browserpod:song',
      { ifAvailable: true },
      expect.any(Function),
    );
    expect(pod.boot).not.toHaveBeenCalled();
  });
});
