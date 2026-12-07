// The web host: den-kit as a page anyone opens in a browser, built into static
// files (web.html) that a server sends with the headers web/server.ts sets. The
// page holds no key and reaches no server of its own, so it provides what a
// browser alone can: works in the browser's storage, pictures of its tab and the
// names of its system's keys. It has no AI, no workspace and no sandbox, so code
// parts do not show here.
import type { Host } from '../src/host/index.ts';
import { startEditor } from '../src/editor/start.ts';
import { browserStorage } from '../desktop/page/storage.ts';
import { browserKeys } from '../desktop/page/keys.ts';
import { tabCapture } from '../dev/tab-capture.ts';

const host: Host = {
  storage: browserStorage(),
  ai: null,
  account: null,
  workspace: {
    kind: null,
    create: () => Promise.reject(new Error('Project tools are unavailable.')),
    reason: 'Project tools are not available in the browser.',
  },
  sandbox: null,
  fetch: null,
  screenCapture: tabCapture(),
  audio: null,
  consent: null,
  lifecycle: null,
  keys: browserKeys(),
};
// Checks open the page with ?noStart to begin on the starter instead of the start screen.
const session = await startEditor(host, {
  mount: '#app',
  noStart: new URLSearchParams(location.search).has('noStart'),
});
// Tests drive the same session.
(window as unknown as { __kit: typeof session }).__kit = session;
