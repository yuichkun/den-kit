// The browser editor's page. Its server gives it the values of its deployment (web/deployment.ts).
import bridgeConfig from 'virtual:kit-bridge';
import audio from 'virtual:kit-host-audio';
import workspace from 'virtual:kit-workspace';
import { saveFile } from './save-file.ts';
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
import { CONSENT_KEY, allowsCrashes, readKept } from '../consent/answers.ts';
import { browserDevice, runFacts, sentDevice } from '../consent/header.ts';
import { pageConsent } from '../consent/page.ts';
import { webCrashReports } from './crash-reports.ts';

// A service worker another app left on this address would keep the page from being cross-origin isolated (see browserpod.ts).
if (!globalThis.crossOriginIsolated && 'serviceWorker' in navigator)
  void import('../desktop/page/browserpod.ts').then(m => m.clearForeignServiceWorkers());

const query = new URLSearchParams(location.search);
const number = (key: string) =>
  query.has(key) && Number.isFinite(Number(query.get(key))) ? Number(query.get(key)) : undefined;
// The bridge's token comes from the page's server by fetch(), not from a module that any script here could import.
let bridgeToken: string | null = null;
const bridge = bridgeConfig.bridge
  ? new BridgeClient({
      token: null,
      fetchToken: async signal => {
        const token = await fetchBridgeToken(signal);
        if (token) bridgeToken = token;
        return token;
      },
    })
  : null;
bridge?.start();
const storage = browserStorage();
void navigator.storage?.persist?.().catch(() => false);
const version = document.querySelector<HTMLMetaElement>('meta[name="den-kit-version"]');
const { work, account, share, app, data } = readDeployment(document);
const originFor = work ? (label: string) => work.replace('*', label) : null;
const sending = pageConsent({
  storage,
  account: browserAccount(account, share, async () => {
    if (session.importing.value || !session.canLeave()) return false;
    await session.flush();
    return (
      !storage.hasTemporaryFiles() ||
      confirm(
        'This browser can only keep some files until you leave the page. Cancel and export your work to keep them. Continue to sign in and lose those files?',
      )
    );
  }),
  receiver: data?.receiver ?? null,
  contact: data?.contact ?? null,
  policy: data?.policy ?? null,
  list: document.querySelector<HTMLMetaElement>('meta[name="den-kit-data-list"]')!.content,
  scope: 'browser',
  crashes: data?.crashReports
    ? webCrashReports({
        ...data.crashReports,
        version: version?.content,
        redactions: () => (bridgeToken ? [[bridgeToken, '[key]']] : []),
        sentry: () => import('./sentry.ts'),
        kept: async () => allowsCrashes(readKept(await storage.read(CONSENT_KEY))),
      })
    : null,
  header: () => runFacts('web', version?.content, browserDevice()),
});
/** The word a link to this page gave for where it was placed (?from=), which the address then no longer shows. */
function linkedFrom(): string | undefined {
  const url = new URL(location.href);
  const from = url.searchParams.get('from');
  if (from === null) return undefined;
  url.searchParams.delete('from');
  history.replaceState(history.state, '', url);
  return from;
}
const host: Host = {
  build: version ? { version: version.content, commit: version.dataset.commit || null } : undefined,
  about: { host: 'web', device: sentDevice(browserDevice()) },
  telemetry: record => bridge?.telemetry(record),
  storage,
  saveFile,
  ai: bridge
    ? editorAI(bridge, tabCapture(), false, true)
    : absent({
        reason: 'Use the den-kit app to make music with AI.',
        ...(app && { link: { label: 'Get the app', url: app } }),
      }),
  account: sending.account,
  workspace,
  sandbox: originFor ? workSandbox(originFor, storage) : absent(),
  fetch: browserFetch,
  audio: audio ?? absent(),
  consent: sending.consent,
  openedFiles: absent(),
  lifecycle: absent(),
  video: pageVideo(),
  // A browser asks the person before each picture of a page.
  picture: absent(),
  keys: browserKeys(),
};
const session = await startEditor(host, {
  mount: '#app',
  compileTimeoutMs: number('compileTimeout'),
  rotateAfter: number('rotateAfter'),
  noStart: query.has('noStart'),
  from: linkedFrom(),
});
// After den-kit's own listeners: what it records as the page goes away is sent with the rest.
sending.followPage(window);
// Tests drive the same session.
(window as unknown as { __kit: typeof session }).__kit = session;
const target = part(host.account) && accountReturn();
if (target) window.dispatchEvent(new Event(`den-kit:open-${target}`));
