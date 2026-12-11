// Window decisions are pure policy inputs. sandbox-contract.test.ts covers
// the work responses through Fetch and the Node adapter.
import { describe, expect, it } from 'vite-plus/test';
import { SandboxServer, mayNavigate, proxyConfig, validOrigin } from '../../sandbox/desktop.ts';
import { workPermission } from '../../desktop/permissions.ts';
describe('the rules the window applies', () => {
  it("a code part's frame stays on its own origin; den-kit's frames may open a work or den-kit's own services", async () => {
    const port = 5247;
    const sandbox = new SandboxServer({ port, content: () => null, refused: () => {} });
    sandbox.open('work-a', { origins: [], devices: [], files: {} });
    sandbox.open('work-b', { origins: [], devices: [], files: {} });
    const own = { origin: 'http://127.0.0.1:5247', hosts: ['*.browserpod.io'] };
    const a = `http://work-a.localhost:${port}`;
    const inPart = { url: `${a}/?part=x`, origin: a };
    expect(mayNavigate(sandbox, inPart, `${a}/?part=x&r=2`, own)).toBe(true);
    expect(mayNavigate(sandbox, inPart, 'https://evil.example/', own)).toBe(false);
    expect(mayNavigate(sandbox, inPart, `http://work-b.localhost:${port}/`, own)).toBe(false);
    expect(mayNavigate(sandbox, inPart, 'https://rt.browserpod.io/', own)).toBe(false);
    const fresh = { url: 'about:blank', origin: 'http://127.0.0.1:5247' };
    expect(mayNavigate(sandbox, fresh, `${a}/?part=x`, own)).toBe(true);
    expect(mayNavigate(sandbox, fresh, `http://work-c.localhost:${port}/`, own)).toBe(false);
    expect(mayNavigate(sandbox, fresh, 'https://rt.browserpod.io/x', own)).toBe(true);
    expect(mayNavigate(sandbox, fresh, 'https://evil.example/', own)).toBe(false);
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
