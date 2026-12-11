// startEditor, which a host calls with what it provides (src/host). It opens the
// last work, or the start screen on the very first launch, mounts den-kit's
// screens, and saves the record before the host quits.
import { createApp, h } from 'vue';
import type { Host } from '../host/index.ts';
import { AiRequests } from '../ai/requests.ts';
import { LlmController } from '../ai/llm.ts';
import { PodSession } from '../workspace/pod-session.ts';
import { defineWidgets } from '../screen/widgets/widgets.ts';
import App from './App.vue';
import { KitSession, RECORD_PREFIX } from './session.ts';
import { kitFiles } from '../screen/kit-files.ts';
import { CodeParts } from './code-parts.ts';
import { hostRecords } from './records.ts';
import { sweepContents } from '../work/asset-store.ts';
import { savedTheme, useTheme } from './theme.ts';
import './styles.ts';

export interface EditorOptions {
  /** The element den-kit mounts into. */
  mount: string | Element;
  /** Tests: how long a compile may take, and when the audio context is replaced. */
  compileTimeoutMs?: number;
  rotateAfter?: number;
  /** Tests: never open on the start screen. */
  noStart?: boolean;
}

export async function startEditor(host: Host, options: EditorOptions): Promise<KitSession> {
  useTheme(savedTheme());
  defineWidgets();
  let unsaved = (_key: string) => {};
  const records = await hostRecords(host.storage, RECORD_PREFIX, key => unsaved(key));
  const session = new KitSession({
    host,
    storage: records,
    compileTimeoutMs: options.compileTimeoutMs,
    rotateAfter: options.rotateAfter,
  });
  unsaved = key => session.recordNotSaved(key);
  // Nothing saved yet (the very first launch): open on the start screen.
  const firstRun = !session.restore('bass') && !options.noStart;
  if (records.unread())
    session.toast(
      'error',
      'den-kit could not read some of what it saved, so it leaves that as it was and saves no changes over it. Reopen den-kit to try again.',
    );
  const opened = session.doc.value;
  void session.lock.claim(opened.id).then(ours => {
    if (!ours) session.refused.value = opened.name;
    // Only a window that holds its work sweeps: another one may be keeping contents it has not saved a record of yet.
    else {
      void sweepContents(host.storage, hash => session.assets.keptThisSession(hash));
      if (!records.unread())
        void pruneWorkState(host, opened.id, () => session.doc.value.id === opened.id).catch(
          () => {},
        );
    }
  });
  if (host.ai) {
    session.bridge = host.ai;
    host.ai.start();
    session.requests = new AiRequests(session);
    session.llm = new LlmController(session, session.requests, host.ai);
  }
  session.pod = new PodSession(session, host.workspace, kitFiles());
  session.codeParts = new CodeParts(session, session.pod, host);
  host.lifecycle?.beforeQuit(async () => {
    await session.finishMyParts();
    session.saveNow();
    try {
      await records.flush();
    } finally {
      await session.pod?.flush();
    }
  });
  createApp({ render: () => h(App, { session, firstRun }) }).mount(options.mount);
  session.startHostedSound();
  return session;
}

// Only a startup snapshot expires. A work held by another editor or a still
// running pod keeps its state. Without Web Locks, defer collection.
async function pruneWorkState(host: Host, keep: string, current: () => boolean) {
  const locks = navigator.locks;
  if (!locks) return;
  const factory = host.workspace.kind ? host.workspace : null;
  const prefixes = ['den-kit:allowed:', 'den-kit:built-parts:', 'den-kit:conversation:'];
  const ids = new Set(factory?.staleDisks?.() ?? []);
  for (const prefix of prefixes)
    for (const key of await host.storage.keys(prefix)) ids.add(key.slice(prefix.length));
  ids.delete(keep);
  for (const id of ids) {
    if (!current()) return;
    await locks.request('den-kit:work:' + id, { ifAvailable: true }, async lock => {
      if (!lock || !current()) return;
      await locks.request('den-kit:browserpod:' + id, { ifAvailable: true }, async disk => {
        if (!disk || !current()) return;
        await factory?.removeDisk?.(id);
        await Promise.all(prefixes.map(prefix => host.storage.remove(prefix + id)));
      });
    });
  }
}
