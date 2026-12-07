import { describe, expect, it } from 'vite-plus/test';
import { aiFailure, aiUnavailable } from '../../../desktop/page/ai-wording.ts';

describe('installed-app AI recovery', () => {
  it.each(['connection-timeout', 'response-timeout'])(
    'explains %s without exposing service diagnostics',
    code => {
      const message = aiFailure({
        code,
        message: 'Connection refused at a private proxy endpoint',
      });
      expect(message).toMatch(/Check your internet connection/);
      expect(message).toMatch(/send your request again/);
      expect(message).not.toMatch(/proxy|endpoint/);
    },
  );
  it('offers Settings for sign-in and reconnecting for a lost connection', () => {
    expect(aiUnavailable(true, 'login')).toMatch(
      /Sign in with ChatGPT or enter an OpenAI API key in Settings/,
    );
    expect(aiUnavailable(false, 'login')).toMatch(/AI status to reconnect/);
  });

  it('keeps backend details and terminal instructions out of request failures', () => {
    const backend =
      'Codex crashed reading /private/auth.json; token=private-key; run npm ci or vp install --frozen-lockfile';
    for (const code of ['login', 'crashed', 'unknown']) {
      const message = aiFailure({ code, message: backend, fix: 'Set KIT_CODEX_BIN in .env.' });
      expect(message).not.toMatch(
        /Codex|auth\.json|private-key|npm ci|vp install|KIT_CODEX_BIN|\.env/,
      );
      expect(message).toMatch(/Settings|request again|sending it again|reconnect/);
    }
  });

  it('points a refused or used-up API key to Settings, not to ChatGPT sign-in', () => {
    const rejected = aiFailure({ code: 'key-rejected', message: '401 Unauthorized' });
    expect(rejected).toMatch(/did not accept your API key/);
    expect(rejected).toMatch(/Settings/);
    const limit = aiFailure({ code: 'key-limit', message: 'usage limit reached' });
    expect(limit).toMatch(/API key reached its usage limit/);
    for (const message of [rejected, limit]) expect(message).not.toMatch(/ChatGPT|Codex/);
  });

  it('uses account usage recovery for a limit failure instead of asking for installation', () => {
    const message = aiFailure({ code: 'failed', message: 'HTTP 429: usage limit reached' });
    expect(message).toMatch(/ChatGPT usage limit/);
    expect(message).toMatch(/Settings/);
    expect(message).not.toMatch(/restart|terminal|npm|\bvp\b/);
  });

  it('can recover an expired account even when Settings still shows it as signed in', () => {
    for (const detail of ['HTTP 401 Unauthorized', 'ChatGPT refresh token expired']) {
      const message = aiFailure({
        code: 'request',
        message: `${detail}; token=private-key; run npm ci or vp install --frozen-lockfile`,
        fix: 'Set KIT_CODEX_BIN in .env.',
      });
      expect(message).toMatch(/Open Settings/);
      expect(message).toMatch(/Sign out if you are signed in, then sign in with ChatGPT/);
      expect(message).toMatch(/send your request again/);
      expect(message).not.toMatch(
        /401|Unauthorized|token|private-key|npm ci|vp install|KIT_CODEX_BIN|\.env/,
      );
    }
    const signedOut = aiFailure({ code: 'login', message: 'Codex is not signed in.' });
    expect(signedOut).toMatch(/Sign in with ChatGPT or enter an OpenAI API key in Settings/);
    expect(signedOut).not.toMatch(/Sign out/);
  });
  it('says what to remove from a request the AI bridge refused, without the refusal itself', () => {
    const message = aiFailure({
      code: 'refused',
      message: 'llm.start instructions must be up to 60000 characters',
    });
    expect(message).toMatch(/too large/);
    expect(message).toMatch(/Remove some sketches or attachments/);
    expect(message).not.toMatch(/llm\.start|60000|restart/);
  });
});
