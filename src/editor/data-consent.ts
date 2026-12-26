// What den-kit says about the data it may send (src/host/consent.ts), in the same words on its question
// (DataConsent.vue), in Settings and in notices about the account's answer (DataNotice.vue), and
// the host's answer as those screens show it.
import { shallowReactive } from 'vue';
import { withDeadline } from '../work/deadline.ts';
import type { Consent, ConsentState, DataChoice, DataKind } from '../host/index.ts';

export const DATA_TITLE = 'Help improve den-kit';
export const DATA_UNCONFIRMED =
  'Your data settings may not have reached your account. Check Settings → Data while signed in.';

/** Each kind of data, as den-kit names it and says what it holds. */
export const dataText = (
  consent: Pick<Consent, 'scope'>,
): Record<DataKind, { title: string; detail: string }> => ({
  usage: {
    title: 'Usage data',
    detail:
      'What you do in den-kit and when, such as starting a work, adding a module or asking the AI, and how long it takes. ' +
      'This includes how many modules and controls of each kind a work has, which AI service and model you use and how many tokens, ' +
      'your den-kit version and settings, and your device (such as OS, processor, memory and audio output). ' +
      `It is sent with random IDs for this ${consent.scope}, each launch and each work, and your country, time zone and language. ` +
      'If you sign in, it is linked to your account, including what was sent before. ' +
      'Never the work itself (how modules are connected, their values, the names you type), ' +
      'nor your code, sounds, images, AI conversations, files or sign-in details.',
  },
  crashes: {
    title: 'Crash reports',
    detail: 'What went wrong when den-kit crashes or hits an unexpected error. Sent to Sentry.',
  },
});

/** What the person can do about their answer later, under the question. */
export const dataLater = (consent: Pick<Consent, 'kinds'>): string =>
  consent.kinds.includes('usage')
    ? 'You can change this anytime in Settings, where you can also see your ID to ask us for a copy of your data. ' +
      'Turning off Usage data deletes the usage data already sent.'
    : 'You can change this anytime in Settings.';

/** What an answer allows; nothing while the person has not answered. */
export const dataChoice = (state: ConsentState | null): DataChoice =>
  state?.is === 'answered'
    ? { usage: !!state.usage, crashes: state.crashes }
    : { usage: false, crashes: false };

/** The kinds this device began to send because the account allows them, as a notice names them. */
export const dataBegun = (kinds: readonly DataKind[]): string =>
  kinds.map(kind => (kind === 'usage' ? 'usage data' : 'crash reports')).join(' and ');

/** The host's answer for den-kit's screens: read as den-kit opens, and again each time the host says it changed. */
export function dataConsent(consent: Consent) {
  const view = shallowReactive({
    consent,
    /** The answer; null until it is read, and when it cannot be read. */
    state: null as ConsentState | null,
    /** The answer could not be confirmed. */
    unread: false,
    /** An answer is being kept. */
    busy: false,
    /** The last answer could not be kept. */
    failed: false,
    set: (choice: DataChoice) => save(() => consent.set(choice)),
    setKind: (kind: DataKind, on: boolean): Promise<boolean> =>
      save(() => consent.set({ ...dataChoice(view.state), [kind]: on }, kind)),
    get canApplyLocalOff(): boolean {
      const state = this.state;
      return (
        state?.is === 'answered' &&
        state.of === 'account' &&
        !!state.localOff?.length &&
        !state.checking &&
        !state.pending &&
        !!consent.applyLocalOff
      );
    },
    applyLocalOff(): Promise<boolean> {
      if (!view.canApplyLocalOff) return Promise.resolve(false);
      return save(() => consent.applyLocalOff!());
    },
    told,
    /** Stops following the host. */
    stop: consent.onChange(() => void read()),
  });
  let reads = 0;
  async function read() {
    const id = ++reads;
    try {
      const state = await withDeadline(10_000, () => consent.state());
      if (id !== reads) return;
      view.state = state;
      view.unread = false;
    } catch {
      if (id !== reads) return;
      view.state = null;
      view.unread = true;
    }
  }
  /** A timeout leaves the answer unknown until the host confirms it. */
  async function save(write: () => Promise<void>): Promise<boolean> {
    if (view.busy) return false;
    view.busy = true;
    view.failed = false;
    try {
      await withDeadline(90_000, write);
      await read();
      return !view.unread;
    } catch (error) {
      if (error instanceof Error && error.name === 'TimeoutError') {
        ++reads;
        view.state = null;
        view.unread = true;
      } else view.failed = true;
      return false;
    } finally {
      view.busy = false;
    }
  }
  /** The person has seen the notices about their data settings. */
  async function told() {
    try {
      await consent.told();
    } catch {
      /* the notice comes again the next time den-kit opens */
    }
  }
  void read();
  return view;
}

export type DataConsentView = ReturnType<typeof dataConsent>;
