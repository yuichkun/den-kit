// The development host runs the editor with a local bridge and optional project tools.
import bridgeConfig from 'virtual:kit-bridge';
import audio from 'virtual:kit-host-audio';
import podConfig from 'virtual:kit-pod';
import type { Host, PodFactory } from '../src/host/index.ts';
import { startEditor } from '../src/editor/start.ts';
import { editorAI } from '../desktop/page/ai.ts';
import { BridgeClient, fetchBridgeToken } from '../desktop/page/bridge-client.ts';
import { browserStorage } from '../desktop/page/storage.ts';
import { tabCapture } from './tab-capture.ts';
import { browserKeys } from '../desktop/page/keys.ts';
import { devSandbox } from './sandbox.ts';

// A service worker another app left on this address would keep the page from being cross-origin isolated (see browserpod.ts).
if (!globalThis.crossOriginIsolated && 'serviceWorker' in navigator)
  void import('../desktop/page/browserpod.ts').then(m => m.clearForeignServiceWorkers());

const query = new URLSearchParams(location.search);
const number = (key: string) =>
  query.has(key) && Number.isFinite(Number(query.get(key))) ? Number(query.get(key)) : undefined;
const apiKey = podConfig.apiKey;
const workspace: PodFactory = podConfig.fakeUrl
  ? {
      kind: 'fake',
      create: async work =>
        (await import('./fake-pod.ts')).connectFakePod(podConfig.fakeUrl!, work),
    }
  : apiKey
    ? {
        kind: 'browserpod',
        startEarly: true,
        create: async (work, progress) =>
          (await import('../desktop/page/browserpod.ts')).bootBrowserPod({
            apiKey,
            audience: 'developer',
            work,
            log: progress,
          }),
      }
    : {
        kind: null,
        create: () => Promise.reject(new Error('Project tools are unavailable.')),
        reason: 'Project tools are not configured.',
        fix: 'Put BROWSERPOD_API_KEY=… in .env (a key from console.browserpod.io), then restart `vp run dev`.',
      };
// The bridge's token comes from the page's server by fetch(), not from a module that any script here could import.
const bridgeToken = bridgeConfig.bridge ? await fetchBridgeToken().catch(() => null) : null;
const bridge = new BridgeClient({ token: bridgeToken });
bridge.start();
const version = document.querySelector<HTMLMetaElement>('meta[name="den-kit-version"]');
const host: Host = {
  build: version ? { version: version.content, commit: version.dataset.commit || null } : undefined,
  telemetry: record => bridge.telemetry(record),
  storage: browserStorage(),
  ai: bridgeConfig.bridge
    ? editorAI(bridge, tabCapture(), false, true)
    : {
        kind: 'none',
        message: 'Use the den-kit app to make music with AI.',
        link: { label: 'Get the app', url: 'https://github.com/yuichkun/den-kit/releases/latest' },
      },
  account: null,
  workspace,
  // Code parts load from each work's own origin on the bridge (none without a bridge).
  sandbox: bridgeToken ? devSandbox(bridgeToken, bridgeConfig.port) : null,
  fetch: null,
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
