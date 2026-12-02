import { describe, expect, it } from 'vite-plus/test';
import {
  accountActions,
  accountStatus,
  settingsError,
  settingsLocked,
  speedChoice,
} from '../../../src/editor/settings-presentation.ts';
import type { AIAccountInfo, AIModel, AISettingsInfo } from '../../../src/host/ai.ts';

const account = (
  login: AIAccountInfo['login'],
  state: AIAccountInfo['codex']['state'],
  signedIn = false,
): AIAccountInfo => ({ login, codex: { state }, signedIn, aiBusy: false });
/** The AI settings beside that account, as a host that offers both reports them. */
const ai = (a: AIAccountInfo): AISettingsInfo => ({
  settings: { model: '', effort: '', speed: '' },
  models: [],
  codex: a.codex,
  aiBusy: a.aiBusy,
});
const both = (a: AIAccountInfo) => ({ ai: ai(a), account: a });

describe('ChatGPT account presentation', () => {
  it.each(['starting', 'waiting', 'checking', 'canceling'] as const)(
    'offers cancellation and locks settings during %s',
    login => {
      expect(accountActions(account(login, 'login'))).toMatchObject({
        cancel: true,
        signIn: false,
        signOut: false,
        reconnect: false,
      });
      expect(settingsLocked(both(account(login, 'login')), false)).toBe(true);
      expect(accountStatus('login', login)).toMatch(/Starting|Waiting|Confirming|Canceling/);
    },
  );

  it('unlocks a failed sign-in, including a failed account check with an existing account', () => {
    expect(accountActions(account('error', 'login'))).toMatchObject({
      signIn: true,
      cancel: false,
    });
    expect(settingsLocked(both(account('error', 'login')), false)).toBe(false);
    expect(accountActions(account('error', 'error', true))).toMatchObject({
      reconnect: true,
      cancel: false,
    });
    expect(accountActions(account('complete', 'ok', true))).toMatchObject({
      signOut: true,
      signIn: false,
      cancel: false,
    });
    expect(settingsLocked(both(account('complete', 'ok', true)), false)).toBe(false);
    expect(accountStatus('ok', 'complete', true)).toBe('Signed in');
  });

  it('keeps settings locked during startup or an AI request', () => {
    expect(settingsLocked(both(account('idle', 'starting')), false)).toBe(true);
    expect(settingsLocked(both({ ...account('complete', 'ok', true), aiBusy: true }), false)).toBe(
      true,
    );
  });

  it('locks the AI settings without an account while there is nothing to choose or Settings is busy', () => {
    const ready = ai(account('idle', 'ok'));
    expect(settingsLocked({ ai: ready, account: null }, false)).toBe(false);
    expect(settingsLocked({ ai: ready, account: null }, true)).toBe(true);
    expect(settingsLocked({ ai: null, account: null }, false)).toBe(true);
    expect(
      settingsLocked({ ai: { ...ready, codex: { state: 'starting' } }, account: null }, false),
    ).toBe(true);
  });

  it.each([
    ['Sign-in timed out', 'Sign-in timed out. Try signing in again.'],
    ['Could not confirm account', 'Your account could not be confirmed. Try signing in again.'],
    ['The browser could not open', 'The sign-in page could not be opened. Try again.'],
  ])('gives actionable recovery for %s', (error, message) => {
    expect(settingsError(error, 'sign-in')).toBe(message);
  });
});

describe('the Speed setting', () => {
  const fast = { id: 'priority', name: 'Fast', description: '2x speed, increased usage' };
  const model = (id: string, isDefault: boolean, speeds: AIModel['speeds']): AIModel => ({
    id,
    name: id,
    isDefault,
    efforts: ['low'],
    speeds,
  });
  const models = [model('sol', true, [fast]), model('luna', false, [])];

  it("offers the model's speeds, the default model's when none is chosen", () => {
    expect(speedChoice(models, '', '')).toEqual({ show: true, speeds: [fast], value: '' });
    expect(speedChoice(models, 'sol', 'priority')).toEqual({
      show: true,
      speeds: [fast],
      value: 'priority',
    });
  });

  it('shows the standard speed for a model without the chosen speed, and the choice again for one with it', () => {
    expect(speedChoice(models, 'luna', 'priority')).toEqual({ show: true, speeds: [], value: '' });
    expect(speedChoice(models, 'sol', 'priority').value).toBe('priority');
    // A speed the model no longer offers (the plan changed) shows as the standard speed.
    expect(speedChoice(models, 'sol', 'ultrafast').value).toBe('');
  });

  it('hides the setting when no model offers a speed besides the standard one', () => {
    expect(speedChoice([model('luna', true, [])], '', '').show).toBe(false);
    expect(speedChoice([], '', '').show).toBe(false);
  });

  it('explains a speed the model does not offer', () => {
    expect(settingsError(new Error('This model does not offer that speed.'), 'settings')).toBe(
      'Choose a speed this model offers.',
    );
    expect(settingsError(new Error('Invalid speed.'), 'settings')).toBe(
      'Choose a speed this model offers.',
    );
  });
});
