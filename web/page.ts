// The web host: den-kit as a page anyone opens in a browser, built into static
// files (web.html) that a server sends with the headers web/server.ts sets. The
// page holds no key, so it provides what a browser alone can: works in the
// browser's storage and pictures of its tab. It has an AI only for a person with
// an access code, on a server that runs one (web/ai.ts). It has no workspace and
// no sandbox, so code parts do not show here.
import type { Host } from '../src/host/index.ts';
import { startEditor } from '../src/editor/start.ts';
import { browserStorage } from '../desktop/page/storage.ts';
import { tabCapture } from '../dev/tab-capture.ts';
import { webAI } from './ai.ts';

const host: Host = {
  storage: browserStorage(),
  ai: await webAI(),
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
};
// Checks open the page with ?noStart to begin on the starter instead of the start screen.
const session = await startEditor(host, {
  mount: '#app',
  noStart: new URLSearchParams(location.search).has('noStart'),
});
// Tests drive the same session.
(window as unknown as { __kit: typeof session }).__kit = session;
