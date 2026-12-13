import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { desktopCodeToolsError } from '../../../desktop/page/code-tools-errors.ts';

afterEach(() => vi.restoreAllMocks());

describe('code tools recovery in the installed app', () => {
  it('offers an app update for an incompatible runtime, without browser setup instructions', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = desktopCodeToolsError(
      new Error(
        'This browser is too old for BrowserPod (Atomics.waitAsync is missing). Update Chrome.',
      ),
    );
    expect(error.fix).toMatch(/Update den-kit/);
    expect(`${error.message} ${error.fix}`).not.toMatch(/BrowserPod|Chrome|Atomics|browser/);
  });

  it('keeps a preview syntax error actionable in the project instead of diagnosing bundled credentials', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = desktopCodeToolsError(new Error('project build failed: Unexpected token export'));
    expect(error.message).toMatch(/project preview/i);
    expect(error.fix).toMatch(/AI.*project.*terminal/s);
    expect(`${error.message} ${error.fix}`).not.toMatch(/app build|maintainer|credential/);
  });

  it('treats a package registry authorization failure as a dependency installation problem', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = desktopCodeToolsError(new Error('npm install failed: HTTP 401 unauthorized'));
    expect(error.message).toMatch(/Project dependencies/);
    expect(error.fix).toMatch(/project dependencies/);
    expect(`${error.message} ${error.fix}`).not.toMatch(/app build|updated build|maintainer/);
  });

  it('does not mistake a generic JavaScript token error for an authentication token failure', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = desktopCodeToolsError(new Error('SyntaxError: Unexpected token export'));
    expect(error.fix).toMatch(/internet connection.*reopen den-kit/s);
    expect(`${error.message} ${error.fix}`).not.toMatch(
      /app build|updated build|credential|access token/,
    );
  });

  it('offers network recovery for a runtime download failure', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    for (const message of ['Failed to fetch', 'The BrowserPod runtime could not be loaded.']) {
      const error = desktopCodeToolsError(new Error(message));
      expect(error.message).toBe('Code tools could not connect.');
      expect(error.fix).toMatch(/internet connection/);
    }
  });

  it('asks to close another window when the project disk is locked', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = desktopCodeToolsError(new Error('This work is open in another window.'));
    expect(error.message).toMatch(/in use/);
    expect(error.fix).toMatch(/Close any other den-kit windows/);
  });

  it('does not remap an already translated failure or duplicate its diagnostic', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = desktopCodeToolsError(new Error('Device already opened in another den-kit tab'));
    expect(desktopCodeToolsError(error)).toBe(error);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(error.fix).toMatch(/Close any other den-kit windows/);
  });

  it.each(['HTTP 401', 'HTTP 403', 'WebSocket connection failed', 'Connection timed out'])(
    'keeps credentials out of %s recovery and diagnostics',
    detail => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const error = desktopCodeToolsError(
        Error(detail + ' at https://example.org/?apiKey=private-key'),
      );
      expect(JSON.stringify([warn.mock.calls, error.message, error.fix])).not.toContain(
        'private-key',
      );
      expect(error.fix).toMatch(/connection/);
      if (detail.includes('timed out')) expect(error.message).toMatch(/longer/);
      if (detail.includes('WebSocket')) expect(error.message).toMatch(/connect/);
    },
  );
});
