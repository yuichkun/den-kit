// The browser editor's page. Its server gives it the work origins and the account service
// (web/deployment.ts).
import bridgeConfig from 'virtual:kit-bridge';
import audio from 'virtual:kit-host-audio';
import workspace from 'virtual:kit-workspace';
import { browserFetch } from './fetch.ts';
import { accountReturn, browserAccount } from './account.ts';
import type { Host } from '../src/host/index.ts';
import { absent, part } from '../src/host/part.ts';
import { startEditor } from '../src/editor/start.ts';
import { editorAI } from '../desktop/page/ai.ts';
import { BridgeClient, fetchBridgeToken } from '../desktop/page/bridge-client.ts';
import { browserStorage } from '../desktop/page/storage.ts';
import { tabCapture } from './tab-capture.ts';
import { pageVideo } from './page-video.ts';
import { browserKeys } from '../desktop/page/keys.ts';
import { workSandbox } from '../sandbox/page.ts';
import { readDeployment } from './deployment.ts';

// A service worker another app left on this address would keep the page from being cross-origin isolated (see browserpod.ts).
if (!globalThis.crossOriginIsolated && 'serviceWorker' in navigator)
  void import('../desktop/page/browserpod.ts').then(m => m.clearForeignServiceWorkers());

const query = new URLSearchParams(location.search);
const number = (key: string) =>
  query.has(key) && Number.isFinite(Number(query.get(key))) ? Number(query.get(key)) : undefined;
// The bridge's token comes from the page's server by fetch(), not from a module that any script here could import.
const bridgeToken = bridgeConfig.bridge ? await fetchBridgeToken().catch(() => null) : null;
const bridge = bridgeConfig.bridge ? new BridgeClient({ token: bridgeToken }) : null;
bridge?.start();
const storage = browserStorage();
void navigator.storage?.persist?.().catch(() => false);
const version = document.querySelector<HTMLMetaElement>('meta[name="den-kit-version"]');
const { work, account } = readDeployment(document);
const originFor = work ? (label: string) => work.replace('*', label) : null;
const host: Host = {
  build: version ? { version: version.content, commit: version.dataset.commit || null } : undefined,
  telemetry: record => bridge?.telemetry(record),
  storage,
  ai: bridge
    ? editorAI(bridge, tabCapture(), false, true)
    : absent({
        reason: 'Use the den-kit app to make music with AI.',
        link: { label: 'Get the app', url: 'https://github.com/yuichkun/den-kit/releases/latest' },
      }),
  account: browserAccount(account, async () => {
    if (session.importing.value || !session.canLeave()) return false;
    await session.flush();
    return (
      !storage.hasTemporaryFiles() ||
      confirm(
        'This browser can only keep some files until you leave the page. Cancel and export your work to keep them. Continue to sign in and lose those files?',
      )
    );
  }),
  workspace,
  sandbox: originFor ? workSandbox(originFor, storage) : absent(),
  fetch: browserFetch,
  audio: audio ?? absent(),
  consent: absent(),
  lifecycle: absent(),
  video: pageVideo(),
  keys: browserKeys(),
};
const session = await startEditor(host, {
  mount: '#app',
  compileTimeoutMs: number('compileTimeout'),
  rotateAfter: number('rotateAfter'),
  noStart: query.has('noStart'),
});
// Tests drive the same session.
(window as unknown as { __kit: typeof session }).__kit = session;
const target = part(host.account) && accountReturn();
if (target) window.dispatchEvent(new Event(`den-kit:open-${target}`));
