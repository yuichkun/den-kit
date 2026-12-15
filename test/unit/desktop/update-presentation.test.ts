import { describe, expect, it } from 'vite-plus/test';
import type { AIWay } from '../../../src/host/ai.ts';
import {
  choiceText,
  settingsError,
  updatePresentation,
  wayStatus,
} from '../../../src/editor/settings-presentation.ts';

describe('update presentation', () => {
  it('hides updates where they do not apply', () => {
    expect(updatePresentation(undefined)).toBeNull();
    expect(updatePresentation({ state: 'off' })).toBeNull();
  });

  it('offers a restart only for a staged update and a check only when one can start', () => {
    expect(updatePresentation({ state: 'ready', version: '0.2.0' })).toEqual({
      text: 'den-kit 0.2.0 is ready. It installs the next time you quit den-kit, or you can restart now.',
      check: false,
      install: true,
    });
    expect(updatePresentation({ state: 'preparing', version: '0.2.0' })).toMatchObject({
      check: false,
      install: false,
    });
    expect(
      updatePresentation({ state: 'downloading', version: '0.2.0', percent: 12 }),
    ).toMatchObject({ text: 'Downloading den-kit 0.2.0… 12%', check: false, install: false });
    expect(updatePresentation({ state: 'current' })).toMatchObject({ check: true, install: false });
    expect(
      updatePresentation({
        state: 'error',
        message: 'den-kit could not check for updates. It will try again later.',
      }),
    ).toMatchObject({ check: true });
    expect(updatePresentation({ state: 'move' })).toMatchObject({ check: false, install: false });
  });

  it('turns restart failures into a next step', () => {
    expect(settingsError(new Error('quitAndInstall failed'), 'update-install')).toBe(
      'The update could not be installed now. It installs the next time you quit den-kit.',
    );
    expect(settingsError(new Error('timeout'), 'update-check')).toBe(
      'Updates could not be checked. Try again later.',
    );
  });
});

describe('connection status', () => {
  const way = (kind: AIWay['kind'], state: AIWay['state'], account?: string): AIWay => ({
    id: 'w',
    kind,
    name: 'Way',
    usage: false,
    state,
    account,
  });
  it('says whether a way is signed in, has its key or is on, and what went wrong', () => {
    expect(wayStatus(way('sign-in', { is: 'on' }, 'a@example.com'))).toEqual({
      text: 'Signed in as a@example.com',
      tone: 'on',
    });
    expect(wayStatus(way('sign-in', { is: 'off' }))).toEqual({
      text: 'Not signed in',
      tone: 'off',
    });
    expect(wayStatus(way('key', { is: 'on' }))).toEqual({ text: 'Key saved', tone: 'on' });
    expect(wayStatus(way('key', { is: 'off' }))).toEqual({ text: 'No key yet', tone: 'off' });
    expect(wayStatus(way('local', { is: 'on' }))).toEqual({ text: 'On', tone: 'on' });
    expect(wayStatus(way('key', { is: 'on', setupError: 'Renew the key.' }))).toEqual({
      text: 'Renew the key.',
      tone: 'warn',
    });
    expect(wayStatus(way('local', { is: 'error', message: 'Not found.' }))).toEqual({
      text: 'Not found.',
      tone: 'warn',
    });
  });
  it('puts what a way uses on one line', () => {
    expect(choiceText({ model: 'Studio', effort: 'xhigh', speed: 'Fast' })).toBe(
      'Studio · Extra high · Fast replies',
    );
    expect(choiceText({ model: 'Studio', effort: '', speed: '' })).toBe('Studio');
    expect(choiceText(undefined)).toBe('');
  });
});
