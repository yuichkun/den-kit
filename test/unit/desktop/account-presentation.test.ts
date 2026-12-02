import { describe, expect, it } from 'vite-plus/test';
import {
  accountActions,
  accountStatus,
  settingsError,
  speedChoice,
} from '../../../src/editor/settings-presentation.ts';
import type { AIAccountInfo, AIModel } from '../../../src/host/ai.ts';

const account = (
  login: AIAccountInfo['login'],
  state: AIAccountInfo['codex']['state'],
  signedIn = false,
) => ({ login, codex: { state }, signedIn, aiBusy: false });

describe('ChatGPT account presentation', () => {
  it.each(['starting', 'waiting', 'checking', 'canceling'] as const)(
    'offers cancellation and locks settings during %s',
    login => {
      expect(accountActions(account(login, 'login'), false)).toMatchObject({
        cancel: true,
        locked: true,
        signIn: false,
        signOut: false,
        reconnect: false,
      });
      expect(accountStatus('login', login)).toMatch(/Starting|Waiting|Confirming|Canceling/);
    },
  );

  it('unlocks a failed sign-in, including a failed account check with an existing account', () => {
    expect(accountActions(account('error', 'login'), false)).toMatchObject({
      locked: false,
      signIn: true,
      cancel: false,
    });
    expect(accountActions(account('error', 'error', true), false)).toMatchObject({
      reconnect: true,
      cancel: false,
    });
    expect(accountActions(account('complete', 'ok', true), false)).toMatchObject({
      signOut: true,
      locked: false,
      signIn: false,
      cancel: false,
    });
    expect(accountStatus('ok', 'complete', true)).toBe('Signed in');
  });

  it('keeps settings locked during startup or an AI request', () => {
    expect(accountActions(account('idle', 'starting'), false).locked).toBe(true);
    expect(accountActions({ ...account('complete', 'ok', true), aiBusy: true }, false).locked).toBe(
      true,
    );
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
