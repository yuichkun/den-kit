import { describe, expect, it, vi } from 'vite-plus/test';
import {
  dataBegun,
  dataChoice,
  dataConsent,
  dataLater,
  dataText,
} from '../../../src/editor/data-consent.ts';
import type { Consent, ConsentState } from '../../../src/host/index.ts';

const install = '3f2c8f8e-5b7a-4c1e-9d2a-6b0e4f1a7c55';
const on: ConsentState = {
  is: 'answered',
  of: 'device',
  usage: { install },
  crashes: false,
  untold: [],
};
/** A host that keeps the answer it is given, and says so. */
function host(first: ConsentState = { is: 'asking' }) {
  let state = first;
  const listeners = new Set<() => void>();
  const change = (next: ConsentState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const consent: Consent = {
    kinds: ['usage', 'crashes'],
    receiver: 'Example Studio',
    contact: 'privacy@example.com',
    policy: 'https://example.com/privacy',
    list: 'https://example.com/usage-data',
    scope: 'install',
    state: vi.fn(async () => state),
    set: vi.fn(async choice =>
      change({
        is: 'answered',
        of: 'device',
        usage: choice.usage ? { install } : null,
        crashes: choice.crashes,
        untold: [],
      }),
    ),
    told: vi.fn(async () => {
      if (state.is === 'answered') change({ ...state, untold: [] });
    }),
    onChange: listener => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    run: async () => null,
    record() {},
  };
  return { consent, change, listeners };
}
const settled = () => new Promise(resolve => setTimeout(resolve));

describe('what den-kit says about the data it may send', () => {
  it('names what one ID stands for as the host says it', () => {
    expect(dataText({ scope: 'install' }).usage.detail).toContain('random IDs for this install,');
    expect(dataText({ scope: 'browser' }).usage.detail).toContain('random IDs for this browser,');
  });

  it('says how to ask for a copy only where usage data can be sent', () => {
    expect(dataLater({ kinds: ['usage', 'crashes'] })).toMatch(
      /see your ID.*deletes the usage data/,
    );
    expect(dataLater({ kinds: ['crashes'] })).toBe('You can change this anytime in Settings.');
  });

  it('reads an answer as what it allows, and no answer as nothing', () => {
    expect(dataChoice(null)).toEqual({ usage: false, crashes: false });
    expect(dataChoice({ is: 'asking' })).toEqual({ usage: false, crashes: false });
    expect(dataChoice({ ...on, crashes: true })).toEqual({ usage: true, crashes: true });
    expect(dataChoice({ ...on, usage: null })).toEqual({ usage: false, crashes: false });
  });

  it('names the kinds a device began to send', () => {
    expect(dataBegun(['usage'])).toBe('usage data');
    expect(dataBegun(['crashes'])).toBe('crash reports');
    expect(dataBegun(['usage', 'crashes'])).toBe('usage data and crash reports');
  });
});

describe("the host's answer on den-kit's screens", () => {
  const local: ConsentState = {
    ...on,
    of: 'account',
    usage: null,
    localOff: ['usage', 'crashes'],
  };

  it('applies both local opt-outs through the host without ever switching sending on', async () => {
    const { consent, change } = host(local);
    const saved = { ...local, localOff: undefined };
    consent.applyLocalOff = vi.fn(async () => change(saved));
    const view = dataConsent(consent);
    await settled();
    expect(view.canApplyLocalOff).toBe(true);
    const applying = view.applyLocalOff();
    expect(view.busy).toBe(true);
    expect(await view.applyLocalOff()).toBe(false);
    expect(await applying).toBe(true);
    expect(consent.applyLocalOff).toHaveBeenCalledTimes(1);
    expect(consent.set).not.toHaveBeenCalled();
    expect(view.state).toEqual(saved);
    expect(view).toMatchObject({ busy: false, failed: false, canApplyLocalOff: false });
  });

  it('identifies the single switch edited in Settings while the other one is paused', async () => {
    const { consent } = host({ ...on, of: 'account', checking: true, usage: null });
    const view = dataConsent(consent);
    await settled();
    expect(await view.setKind('crashes', true)).toBe(true);
    expect(consent.set).toHaveBeenCalledWith({ usage: false, crashes: true }, 'crashes');
  });

  it('only applies local opt-outs to a confirmed account with no pending changes', async () => {
    const { consent, change } = host(local);
    consent.applyLocalOff = vi.fn(async () => {});
    const view = dataConsent(consent);
    for (const state of [
      { is: 'asking' },
      { ...local, of: 'device' },
      { ...local, localOff: [] },
      { ...local, checking: true },
      { ...local, pending: true },
    ] satisfies ConsentState[]) {
      change(state);
      await settled();
      expect(view.canApplyLocalOff).toBe(false);
      expect(await view.applyLocalOff()).toBe(false);
    }
    expect(consent.applyLocalOff).not.toHaveBeenCalled();
    expect(await view.set({ usage: false, crashes: true })).toBe(true);
    expect(consent.set).toHaveBeenCalledWith({ usage: false, crashes: true });
  });

  it('keeps the local opt-outs when applying them fails or the host cannot apply them', async () => {
    const { consent } = host(local);
    const view = dataConsent(consent);
    await settled();
    expect(view.canApplyLocalOff).toBe(false);
    expect(await view.applyLocalOff()).toBe(false);
    consent.applyLocalOff = vi.fn().mockRejectedValue(Error('disk full'));
    expect(await view.applyLocalOff()).toBe(false);
    expect(view).toMatchObject({ state: local, busy: false, failed: true, canApplyLocalOff: true });
    expect(consent.set).not.toHaveBeenCalled();
  });

  it('reads the answer as it opens and each time the host says it changed', async () => {
    const { consent, change } = host();
    const view = dataConsent(consent);
    expect(view.state).toBeNull();
    await settled();
    expect(view.state).toEqual({ is: 'asking' });
    change(on);
    await settled();
    expect(view.state).toEqual(on);
  });

  it('keeps an answer and shows it', async () => {
    const { consent } = host();
    const view = dataConsent(consent);
    await settled();
    expect(await view.set({ usage: true, crashes: false })).toBe(true);
    expect(consent.set).toHaveBeenCalledWith({ usage: true, crashes: false });
    expect(view.state).toEqual(on);
    expect(view).toMatchObject({ busy: false, failed: false });
  });

  it('says when the host could not keep an answer, and leaves the answer before', async () => {
    const { consent } = host(on);
    vi.mocked(consent.set).mockRejectedValueOnce(Error('disk full'));
    const view = dataConsent(consent);
    await settled();
    expect(await view.set({ usage: false, crashes: false })).toBe(false);
    expect(view).toMatchObject({ state: on, busy: false, failed: true });
    expect(await view.set({ usage: true, crashes: true })).toBe(true);
    expect(view.failed).toBe(false);
  });

  it('takes one answer at a time', async () => {
    const { consent } = host();
    let keep!: () => void;
    vi.mocked(consent.set).mockImplementationOnce(() => new Promise<void>(done => (keep = done)));
    const view = dataConsent(consent);
    await settled();
    const first = view.set({ usage: true, crashes: false });
    expect(view.busy).toBe(true);
    expect(await view.set({ usage: false, crashes: true })).toBe(false);
    keep();
    expect(await first).toBe(true);
    expect(consent.set).toHaveBeenCalledTimes(1);
  });

  it('shows no answer when the host cannot read it', async () => {
    const { consent, change } = host(on);
    vi.mocked(consent.state).mockRejectedValueOnce(Error('unreadable'));
    const view = dataConsent(consent);
    await settled();
    expect(view).toMatchObject({ state: null, unread: true });
    change(on);
    await settled();
    expect(view).toMatchObject({ state: on, unread: false });
  });

  it('does not report whether data is sent until a stalled read or save is confirmed', async () => {
    vi.useFakeTimers();
    try {
      const { consent, change } = host(on);
      vi.mocked(consent.state).mockImplementationOnce(() => new Promise(() => {}));
      const view = dataConsent(consent);
      await vi.advanceTimersByTimeAsync(10000);
      expect(view).toMatchObject({ state: null, unread: true });
      change(on);
      await vi.advanceTimersByTimeAsync(0);
      expect(view).toMatchObject({ state: on, unread: false });
      vi.mocked(consent.set).mockImplementationOnce(() => new Promise(() => {}));
      const pending = view.set({ usage: false, crashes: false });
      await vi.advanceTimersByTimeAsync(90000);
      expect(await pending).toBe(false);
      expect(view).toMatchObject({ state: null, unread: true, busy: false });
      const off = { ...on, usage: null };
      change(off);
      await vi.advanceTimersByTimeAsync(0);
      expect(view).toMatchObject({ state: off, unread: false, failed: false });
    } finally {
      vi.useRealTimers();
    }
  });

  it('shows the last answer when an earlier read ends later', async () => {
    const { consent, change } = host();
    let late!: (state: ConsentState) => void;
    vi.mocked(consent.state).mockImplementationOnce(() => new Promise(done => (late = done)));
    const view = dataConsent(consent);
    change(on);
    await settled();
    late({ is: 'asking' });
    await settled();
    expect(view.state).toEqual(on);
  });

  it('tells the host that the person saw what the device began to send', async () => {
    const { consent } = host({ ...on, of: 'account', untold: ['usage'] });
    const view = dataConsent(consent);
    await settled();
    await view.told();
    await settled();
    expect(view.state).toMatchObject({ untold: [] });
    vi.mocked(consent.told).mockRejectedValueOnce(Error('disk full'));
    await expect(view.told()).resolves.toBeUndefined();
  });

  it('stops following the host', async () => {
    const { consent, change, listeners } = host();
    const view = dataConsent(consent);
    await settled();
    view.stop();
    expect(listeners.size).toBe(0);
    change(on);
    await settled();
    expect(view.state).toEqual({ is: 'asking' });
  });
});
