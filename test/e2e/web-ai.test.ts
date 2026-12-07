// The web host with its AI, as people open it: the build (`vp run build`) and the
// gate (web/ai-server.ts) on one origin, in Chromium, with the fake Codex behind
// the bridge. A person's access code arrives in the link they open.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { chromium, type Page } from 'playwright';
import { createBridge, type Bridge } from '../../bridge/server.ts';
import { webServer } from '../../web/server.ts';
import { GATE_ORIGIN, webAI, type WebAI } from '../../web/ai-server.ts';
import { Gate, codeHash, parseAccess } from '../../web/ai-gate.ts';
import { fakeCodex, type FakeCodex } from '../helpers/fake-codex.ts';
import { chromiumPath, kitRoot, openKit, waitCompiled, type Harness } from './harness.ts';

const CODE = 'E2E0-0000-0000-0001';
let h: Pick<Harness, 'browser' | 'url'>;
let server: Server;
let bridge: Bridge;
let codex: FakeCodex;
let ai: WebAI;
before(async () => {
  const dist = join(kitRoot, 'dist');
  assert.ok(existsSync(join(dist, 'web.html')), 'den-kit has no build: run vp run build first');
  codex = fakeCodex();
  bridge = await createBridge({ origins: [GATE_ORIGIN], codex: codex.client });
  await codex.client.start();
  let files: ReturnType<typeof webServer>;
  server = createServer((req, res) => {
    if (!ai.handle(req, res)) files(req, res);
  });
  server.on('upgrade', (req, socket, head) => {
    if (!ai.upgrade(req, socket, head)) socket.destroy();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/`;
  files = webServer(dist, new URL(url).origin);
  ai = webAI({
    origin: url,
    bridge,
    gate: new Gate(
      parseAccess(
        JSON.stringify({
          open: true,
          limits: { requests: 1, tokens: 1_000_000, totalTokens: 1_000_000, turns: 4 },
          codes: { [codeHash(CODE)]: 'e2e' },
        }),
      ),
    ),
  });
  const browser = await chromium.launch({
    executablePath: chromiumPath(),
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
  });
  h = { browser, url };
});
after(async () => {
  await h?.browser.close();
  ai?.close();
  server?.closeAllConnections();
  await new Promise<void>(resolve => server.close(() => resolve()));
  await bridge?.close();
  await codex?.cleanup();
});

const kit = (page: Page, fn: (k: any) => unknown): Promise<any> =>
  page.evaluate(`(${fn.toString()})(window.__kit)`);
/** Open the page as from a link that ends in #code=… (or with no code). */
async function open(code?: string) {
  const requests: string[] = [];
  const opened = await openKit(h as Harness, {
    initScript: code ? `location.hash = '#code=${code}';` : undefined,
    start: false,
  });
  opened.page.on('request', r => requests.push(r.url()));
  await opened.page.click('[data-testid=start-overlay]');
  assert.equal((await waitCompiled(opened.page)).status, 'ok');
  return { ...opened, requests };
}
async function ask(page: Page, text: string) {
  await page.keyboard.press('Control+k');
  await page.keyboard.type(text);
  await page.keyboard.press('Shift+Enter');
  await page.waitForFunction(
    t => {
      const o = (window as any).__kit.requests.history.value
        .filter((x: any) => x.text === t)
        .at(-1);
      return o && !o.live && o.status !== 'working' && o.status !== 'thinking';
    },
    text,
    { timeout: 60000 },
  );
  return kit(page, k => {
    const o = k.requests.history.value.at(-1);
    return { status: o.status, message: o.message };
  });
}

describe('the web host with an AI server', () => {
  it('lets a person with an access code make with the AI, up to their limit', async () => {
    const { page, errors } = await open(CODE);
    await page.waitForFunction(() => (window as any).__kit.bridge?.codexReady, null, {
      timeout: 30000,
    });
    // The code left the address, and stays for the next visit.
    assert.equal(new URL(page.url()).hash, '');
    assert.equal(await page.evaluate(() => localStorage.getItem('den-kit-web-ai-code')), CODE);
    assert.equal((await ask(page, 'brighter')).status, 'applied');
    assert.equal(await kit(page, k => k.doc.value.nodes.cut1.values.hz), 2400);
    assert.equal(await kit(page, k => k.history.peek().author.kind), 'ai-llm');
    // One request was this code's share: the next is refused in words a person can act on.
    const refused = await ask(page, 'more resonance');
    assert.match(refused.message, /used all the AI requests that come with your link/);
    assert.equal(await kit(page, k => k.doc.value.nodes.filter1.values.resonance !== 3), true);
    assert.deepEqual(codex.violations(), []);
    assert.deepEqual(errors, []);
    await page.close();
  });

  it('keeps working by hand when the code is not known', async () => {
    const { page } = await open('NOPE-0000-0000-0000');
    await page.waitForFunction(
      () => (window as any).__kit.bridge?.state.value === 'refused',
      null,
      {
        timeout: 30000,
      },
    );
    assert.match(
      await kit(page, k => k.bridge.wording.unavailable(false, undefined)),
      /no longer gives access to AI/,
    );
    await kit(page, k => k.commit([{ op: 'setValue', node: 'cut1', port: 'hz', value: 900 }]));
    assert.equal(await kit(page, k => k.doc.value.nodes.cut1.values.hz), 900);
    await page.close();
  });

  it('has no AI, and asks for none, without a code', async () => {
    const { page, requests } = await open();
    assert.equal(await kit(page, k => k.llm === null && k.bridge === null), true);
    assert.deepEqual(
      requests.filter(url => url.includes('/__kit/')),
      [],
    );
    await page.close();
  });
});
