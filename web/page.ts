// The browser editor. Its entry configuration supplies the workspace, audio, AI and work origins.
import bridgeConfig from 'virtual:kit-bridge';
import audio from 'virtual:kit-host-audio';
import workspace from 'virtual:kit-workspace';
import { browserFetch } from './fetch.ts';
import type { Host } from '../src/host/index.ts';
import { startEditor } from '../src/editor/start.ts';
import { BridgeClient, fetchBridgeToken } from '../desktop/page/bridge-client.ts';
import { browserStorage } from '../desktop/page/storage.ts';
import { developerWording } from './ai-wording.ts';
import { tabCapture } from './tab-capture.ts';
import { browserKeys } from '../desktop/page/keys.ts';
import { browserSandbox } from './sandbox.ts';

// A service worker another app left on this address would keep the page from being cross-origin isolated (see browserpod.ts).
if (!globalThis.crossOriginIsolated && 'serviceWorker' in navigator)
  void import('../desktop/page/browserpod.ts').then(m => m.clearForeignServiceWorkers());

const query = new URLSearchParams(location.search);
const number = (key: string) =>
  query.has(key) && Number.isFinite(Number(query.get(key))) ? Number(query.get(key)) : undefined;
// The bridge's token comes from the page's server by fetch(), not from a module that any script here could import.
const bridgeToken = bridgeConfig.bridge ? await fetchBridgeToken().catch(() => null) : null;
const storage = browserStorage();
void navigator.storage?.persist?.().catch(() => false);
const host: Host = {
  storage,
  // Without a token (no bridge was started) the AI says it is offline and the editor works on.
  // Settings chooses the model, effort and speed through the bridge (scripts/dev.ts lets it).
  ai: bridgeConfig.bridge
    ? new BridgeClient({
        token: bridgeToken,
        wording: developerWording,
        settings: 'bridge',
      })
    : null,
  account: null,
  workspace,
  sandbox: browserSandbox(
    label => bridgeConfig.workOrigin.replace('{label}', label).replace('{port}', location.port),
    storage,
  ),
  fetch: browserFetch,

  screenCapture: tabCapture(),
  audio,
  consent: null,
  lifecycle: null,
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
