// startEditor, which a host calls with what it provides (src/host). It opens the
// last work, or the start screen if none could be restored, mounts den-kit's
// screens, and saves the record before the host quits.
import ActivityIndicator from '../screen/ActivityIndicator.vue';
import { withDeadline } from '../work/deadline.ts';
import { createApp, h, ref, shallowReactive, watchEffect, type Ref } from 'vue';
import type { Host } from '../host/index.ts';
import { AiRequests } from '../ai/requests.ts';
import { LlmController } from '../ai/llm.ts';
import { PodSession } from '../workspace/pod-session.ts';
import { defineWidgets } from '../screen/widgets/widgets.ts';
import App from './App.vue';
import { CODE_DRAFTS } from './code-draft.ts';
import { claimLock, pruneWorkState } from './work-lock.ts';
import { AUTOSAVE_KEY, KitSession, RECORD_PREFIX } from './session.ts';
import { kitFiles } from '../screen/kit-files.ts';
import { CodeParts } from './code-parts.ts';
import { hostRecords } from './records.ts';
import { sweepContents } from '../work/asset-store.ts';
import { savedTheme, useTheme } from './theme.ts';
import { RECORDS } from './usage/catalog.ts';
import { Usage, followConsent } from './usage/recorder.ts';
import { watchUsage } from './usage/watch.ts';
import './styles.ts';

export interface EditorOptions {
  /** The element den-kit mounts into. */
  mount: string | Element;
  /** Tests: how long a compile may take, and when the audio context is replaced. */
  compileTimeoutMs?: number;
  rotateAfter?: number;
  /** Tests: never open on the start screen. */
  noStart?: boolean;
  /** The word a link to den-kit gave for where it was placed, for usage records (docs/usage-data.md). */
  from?: string;
}

// The editor cannot be mounted until we know which records belong to this window.
function showStartup(mount: EditorOptions['mount'], text: string) {
  const failure = ref('');
  const pending = createApp({
    render: () =>
      h('div', { class: 'refused' }, [
        failure.value
          ? h('p', { role: 'alert' }, failure.value)
          : h('p', { role: 'status' }, [h(ActivityIndicator), text]),
      ]),
  });
  pending.mount(mount);
  return {
    close: () => pending.unmount(),
    fail: (message: string) => {
      failure.value = message;
    },
  };
}

export async function startEditor(host: Host, options: EditorOptions): Promise<KitSession> {
  useTheme(savedTheme());
  defineWidgets();
  let unsaved = (_key: string) => {};
  // Claim before reading: even two fresh works with different IDs share one record.
  const opening = showStartup(options.mount, 'Opening your work…');
  let release: (() => void) | null = null;
  const records = await withDeadline(30_000, async signal => {
    const lock = await claimLock(AUTOSAVE_KEY);
    if (signal.aborted) {
      lock?.();
      return null;
    }
    release = lock;
    return lock ? hostRecords(host.storage, RECORD_PREFIX, key => unsaved(key), signal) : null;
  }).catch(() => undefined);
  const session = new KitSession({
    host,
    storage: records ?? null,
    deferAutosave: true,
    compileTimeoutMs: options.compileTimeoutMs,
    rotateAfter: options.rotateAfter,
  });
  const refuse = (message?: string) => {
    release?.();
    session.lock.release();
    session.refused.value =
      message ?? 'Could not open your saved work in time. Reload den-kit to try again.';
    if (message) {
      opening.close();
      createApp({ render: () => h(App, { session }) }).mount(options.mount);
    } else opening.fail(session.refused.value);
    return session;
  };
  if (records === undefined) return refuse();
  if (!records) return refuse('den-kit is already open in another window.');
  unsaved = key => session.recordNotSaved(key);
  // The start screen also offers recovery when the saved work could not be read.
  const restored = session.restore('bass');
  const firstRun = !restored && !options.noStart;
  if (records.unread())
    session.toast(
      'error',
      'den-kit could not read some of what it saved, so it leaves that as it was and saves no changes over it. Reopen den-kit to try again.',
    );
  const opened = session.doc.value;
  const claimed = await withDeadline(30_000, () => session.lock.claim(opened.id)).catch(
    () => undefined,
  );
  if (claimed === undefined) return refuse();
  if (!claimed) return refuse(`“${opened.name}” is open in another den-kit window.`);
  if (!firstRun) session.beginAutosave();
  void sweepContents(host.storage, hash => {
    // An asset imported while the sweep runs may not be in the saved record yet.
    return session.assets.keptThisSession(hash);
  });
  const withAI = session.feature('ai');
  if (withAI.is === 'available') {
    session.bridge = withAI.ai;
    withAI.ai.start();
    session.requests = new AiRequests(session);
    session.llm = new LlmController(session, session.requests, withAI.ai);
  }
  // Only a successfully restored record identifies the work we must keep.
  const saved = restored && !records.unread() ? opened.id : null;
  void pruneWorkState(host, session, saved).catch(() => {});
  session.pod = new PodSession(session, session.feature('codeTools'), kitFiles());
  session.codeParts = new CodeParts(session, session.pod, host);
  const sending = session.feature('sendingData');
  if (sending.is === 'available') {
    const { consent } = sending;
    const usage = new Usage(consent, records);
    session.usage = usage;
    const broken = !restored && !!session.autosaveRecovery.value;
    const from = RECORDS['app.start'].from.find(word => word === options.from);
    watchUsage(session, usage, {
      launch: {
        first: !restored && !broken,
        restore: restored ? 'ok' : broken ? 'broken' : 'none',
        startup_ms: performance.now(),
        from,
      },
      crashes: async () => {
        const state = await consent.state();
        return state.is === 'answered' && consent.kinds.includes('crashes')
          ? state.crashes
          : undefined;
      },
    });
    followConsent(usage, consent);
    // A page kept for the Back button may be shown again, and goes on with its run.
    window.addEventListener('pagehide', event => {
      if (!event.persisted) usage.stop();
    });
  }
  const drafts = shallowReactive(new Set<Ref<boolean>>());
  const hasDraft = () => [...drafts].some(dirty => dirty.value);
  const app = session.feature('app');
  if (app.is === 'available') {
    let saved: typeof session.doc.value | undefined;
    app.lifecycle.beforeQuit({
      hasDraft,
      async save() {
        saved = await session.flush();
      },
      isSaved: () => session.doc.value === saved,
      close: () => {
        session.llm?.stop();
        session.usage?.stop();
      },
    });
  } else {
    // Leave the browser's back/forward cache alone while there is nothing to lose.
    watchEffect(cleanup => {
      if (!hasDraft()) return;
      const ask = (event: BeforeUnloadEvent) => {
        event.preventDefault();
        event.returnValue = true;
      };
      window.addEventListener('beforeunload', ask);
      cleanup(() => window.removeEventListener('beforeunload', ask));
    });
  }
  opening.close();
  createApp({ render: () => h(App, { session, firstRun }) })
    .provide(CODE_DRAFTS, drafts)
    .mount(options.mount);
  session.startHostedSound();
  return session;
}
