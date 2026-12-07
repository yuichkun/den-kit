// The names of keys a host gives den-kit (src/host/keys.ts), and how a host in a browser
// picks them from what the browser says it runs on (desktop/page/keys.ts).
import { describe, expect, it } from 'vite-plus/test';
import { macKeys, pcKeys } from '../../../src/host/keys.ts';
import { browserKeys } from '../../../desktop/page/keys.ts';

describe('key names', () => {
  it("writes a Mac's shortcuts as macOS menus do: ⌃⌥⇧⌘ in that order, then the key", () => {
    expect(macKeys.name('mod+Z')).toBe('⌘Z');
    expect(macKeys.name('mod+alt+E')).toBe('⌥⌘E');
    expect(macKeys.name('shift+mod+G')).toBe('⇧⌘G');
    expect(macKeys.name('ctrl+alt+H')).toBe('⌃⌥H');
    expect(macKeys.name('shift+Space')).toBe('⇧Space');
    expect(macKeys.name('mod+.')).toBe('⌘.');
    expect(macKeys.name('mod++')).toBe('⌘+');
    expect(macKeys.name('Enter')).toBe('Enter');
  });

  it('writes Windows and Linux shortcuts as Ctrl+Alt+Shift+key; mod and ctrl are both Ctrl', () => {
    expect(pcKeys.name('mod+Z')).toBe('Ctrl+Z');
    expect(pcKeys.name('mod+alt+E')).toBe('Ctrl+Alt+E');
    expect(pcKeys.name('shift+mod+G')).toBe('Ctrl+Shift+G');
    expect(pcKeys.name('ctrl+alt+H')).toBe('Ctrl+Alt+H');
    expect(pcKeys.name('mod+ctrl+X')).toBe('Ctrl+X');
    expect(pcKeys.name('shift+Space')).toBe('Shift+Space');
    expect(pcKeys.name('mod+,')).toBe('Ctrl+,');
    expect(pcKeys.name('mod++')).toBe('Ctrl++');
  });

  it('refuses a modifier it does not know', () => {
    expect(() => pcKeys.name('cmd+Z')).toThrow(/Unknown modifier/);
  });

  it("a browser on macOS, iOS or iPadOS gets a Mac's names, any other a PC's", () => {
    expect(browserKeys({ userAgentData: { platform: 'macOS' } })).toBe(macKeys);
    expect(browserKeys({ platform: 'MacIntel' })).toBe(macKeys);
    expect(browserKeys({ platform: 'iPad' })).toBe(macKeys);
    expect(browserKeys({ userAgentData: { platform: 'Windows' }, platform: 'Win32' })).toBe(pcKeys);
    expect(browserKeys({ userAgentData: { platform: 'Linux' } })).toBe(pcKeys);
    expect(browserKeys({ userAgentData: { platform: 'Chrome OS' } })).toBe(pcKeys);
    expect(
      browserKeys({ platform: '', userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' }),
    ).toBe(macKeys);
    expect(browserKeys({})).toBe(pcKeys);
  });
});
