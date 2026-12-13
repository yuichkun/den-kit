// The app's window rules. test/desktop runs them in Electron with a real work.
import { EventEmitter } from 'node:events';
import type { Session, WebContents } from 'electron';
import { describe, expect, it, vi } from 'vite-plus/test';
import { WebSocket } from 'ws';
import { createBridge } from '../../bridge/server.ts';
import { applyWindowRules, mayNavigate, proxyConfig } from '../../desktop/window-rules.ts';
import { validOrigin } from '../../sandbox/policy.ts';
import { workPermission } from '../../desktop/permissions.ts';

describe('the rules the window applies', () => {
  it('never opens a live reload socket on a work origin', async () => {
    const bridge = await createBridge();
    try {
      const host = 'a'.repeat(32) + '.localhost:' + bridge.port;
      const ws = new WebSocket(`ws://127.0.0.1:${bridge.port}/`, 'vite-hmr', {
        headers: { host, referer: 'http://' + host + '/' },
      });
      await expect(
        new Promise((resolve, reject) => {
          ws.once('open', resolve);
          ws.once('error', reject);
        }),
      ).rejects.toThrow(/404/);
    } finally {
      await bridge.close();
    }
  });

  it('keeps a code part on its origin and lets the editor reach open works and boot frames', () => {
    const own = { origin: 'http://127.0.0.1:5247', hosts: ['*.browserpod.io'] };
    const a = `http://${'a'.repeat(32)}.localhost:5247`;
    const b = `http://${'b'.repeat(32)}.localhost:5247`;
    const allowed = { devices: [], origins: [] };
    const grants = new Map([
      [a, allowed],
      [b, allowed],
    ]);
    const inPart = { url: `${a}/?part=x`, origin: a };
    expect(mayNavigate(grants, inPart, `${a}/?part=x&r=2`, own)).toBe(true);
    for (const url of [
      'https://evil.example/',
      b,
      b + '/boot.html',
      'https://rt.browserpod.io/',
      own.origin,
    ])
      expect(mayNavigate(grants, inPart, url, own)).toBe(false);
    const fresh = { url: 'about:blank', origin: own.origin };
    expect(mayNavigate(grants, fresh, `${a}/?part=x`, own)).toBe(true);
    expect(mayNavigate(grants, fresh, 'https://rt.browserpod.io/x', own)).toBe(true);
    expect(mayNavigate(grants, fresh, 'https://evil.example/', own)).toBe(false);
    grants.delete(a);
    expect(mayNavigate(grants, inPart, b, own)).toBe(false);
    expect(mayNavigate(grants, fresh, a, own)).toBe(false);
    expect(mayNavigate(grants, fresh, a + '/boot.html', own)).toBe(true);
    expect(mayNavigate(grants, fresh, 'http://other.localhost:5247/boot.html', own)).toBe(false);
    expect(mayNavigate(grants, fresh, a.replace('5247', '5257') + '/boot.html', own)).toBe(false);
  });

  it('revokes grants when the page navigates, crashes or is destroyed', async () => {
    const contents = Object.assign(new EventEmitter(), { setWebRTCIPHandlingPolicy: vi.fn() });
    const session = {
      setProxy: vi.fn(async (_settings: { proxyBypassRules: string }) => {}),
      setPermissionCheckHandler: vi.fn(),
      setPermissionRequestHandler: vi.fn(),
    };
    const appOrigin = 'http://127.0.0.1:5247';
    const origin = `http://${'a'.repeat(32)}.localhost:5247`;
    const permissions = await applyWindowRules({
      contents: contents as unknown as WebContents,
      session: session as unknown as Session,
      appOrigin,
      direct: ['browserpod.io'],
    });
    const check = session.setPermissionCheckHandler.mock.calls[0][0];
    const midi = () => check(contents, 'midi', origin, { isMainFrame: false });
    const bypass = () => session.setProxy.mock.calls.at(-1)![0].proxyBypassRules;
    const allowed = {
      devices: ['midi'],
      origins: ['https://audio.example', 'https://*.bad.example'],
    };
    try {
      expect(() => permissions({ origin: appOrigin, allowed })).toThrow(/work origin/);
      for (const event of ['did-navigate', 'render-process-gone', 'destroyed']) {
        await permissions({ origin, allowed });
        expect(midi()).toBe(true);
        expect(bypass()).toBe('browserpod.io,audio.example');
        contents.emit(event);
        expect(midi()).toBe(false);
        expect(bypass()).toBe('browserpod.io');
      }
    } finally {
      contents.emit('destroyed');
    }
  });

  it('devices by work, and the proxy rules', () => {
    expect(workPermission(['midi'], 'midi')).toBe(true);
    expect(workPermission(['midi'], 'midiSysex')).toBe(true);
    expect(workPermission(['microphone'], 'midiSysex')).toBe(false);
    expect(workPermission(['midi'], 'media', ['audio'])).toBe(false);
    expect(workPermission(['microphone'], 'media', ['audio'])).toBe(true);
    expect(workPermission(['microphone'], 'media', ['audio', 'video'])).toBe(false);
    expect(workPermission(['microphone', 'camera'], 'media', [])).toBe(true);
    expect(workPermission(['microphone', 'camera', 'midi'], 'geolocation')).toBe(false);
    expect(proxyConfig(4000, ['*.browserpod.io', 'api.example.com'])).toEqual({
      proxyRules: 'http=127.0.0.1:4000;https=127.0.0.1:4000',
      proxyBypassRules: '*.browserpod.io,api.example.com',
    });
    expect(validOrigin('https://api.example.com')).toBe('https://api.example.com');
    expect(validOrigin('wss://live.example.com')).toBe('wss://live.example.com');
    for (const bad of ['http://x.example', 'https://u:p@x.example', 'https://x.example/a', 'nope'])
      expect(validOrigin(bad), bad).toBeNull();
  });
});
