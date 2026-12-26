// The app's own renderer and AI worker, with a loopback model and a stored code part.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { it } from 'node:test';
import { build } from 'esbuild';
import { chromium, type Page } from 'playwright';
import { startLocalModel, toolCall } from '../fakes/delay.ts';

async function waitForLine(input: NodeJS.ReadableStream, pattern: RegExp) {
  for await (const line of createInterface({ input })) {
    const match = pattern.exec(line);
    if (match) return match[1]!;
  }
  throw Error('Electron stopped before ' + pattern);
}

// Store a build just as the pod would. The part only paints on an animation frame.
async function addPart(page: Page) {
  const part = `{ mount(root, kit) {
    return kit.frame(() => { root.style.backgroundColor = '#00ff00'; });
  }}`;
  const js = await build({
    stdin: {
      resolveDir: process.cwd(),
      contents: `import { boot } from './pod-template/src/kit/runtime';
        boot({ './parts/light.ts': async () => ({ default: ${part} }) });`,
    },
    bundle: true,
    write: false,
  });
  const html = await readFile('pod-template/index.html', 'utf8');
  await page.evaluate(
    async ({ html, js, source }) => {
      const kit = window.__kit;
      const added = kit.commit([
        { op: 'setProjectFiles', files: { 'src/parts/light.ts': source } },
        {
          op: 'addElement',
          element: {
            id: 'light1',
            kind: 'code',
            part: 'light',
            rect: { x: 16, y: 16, w: 80, h: 80 },
          },
        },
      ]);
      if (!added.ok) throw Error(added.error.message);
      const parts = kit.codeParts!;
      const encode = (s: string) => new TextEncoder().encode(s);
      await parts.keep(
        { 'index.html': encode(html.replace('/src/main.ts', '/part.js')), 'part.js': encode(js) },
        parts.builtFrom(),
      );
      await parts.beforeLook(kit.doc.value);
    },
    { html, js: js.outputFiles[0]!.text, source: 'export default ' + part },
  );
}

it('checks the screen and finishes while the app stays minimized', { timeout: 90000 }, async t => {
  const canvas = {
    id: 'square',
    kind: 'canvas',
    rect: { x: 112, y: 16, w: 80, h: 80 },
    code: "export default ctx => { ctx.fillStyle = '#ff0000'; ctx.fillRect(0,0,80,80); }",
  };
  const title = { id: 'title', kind: 'text', text: 'Dawn', rect: { x: 220, y: 16, w: 100, h: 48 } };
  const add = (element: object) =>
    toolCall('kit_apply_ops', { ops: [{ op: 'addElement', element }] });
  // The second edit makes finish run its own check.
  const steps = [
    add(canvas),
    toolCall('kit_look'),
    add(title),
    toolCall('kit_finish', { summary: 'Added a square and title.' }),
  ];
  let results: string[] = [];
  let picture: string | undefined;
  const model = await startLocalModel(async messages => {
    results = messages.filter(m => m.role === 'tool').map(m => String(m.content));
    for (const m of messages)
      if (Array.isArray(m.content)) picture ??= m.content.find(c => c.image_url)?.image_url?.url;
    if (!results.length) {
      const minimized = waitForLine(child.stdout, /^(minimized)$/);
      child.stdin.write('minimize\n');
      await minimized;
    }
    return steps[results.length] ?? { content: 'Done.' };
  }, true);
  const profile = await mkdtemp(join(tmpdir(), 'den-kit-look-'));
  // Playwright's Electron launcher emulates focus even while minimized.
  // Drive the real window from the main process and leave its visibility alone.
  const setup = join(profile, 'minimize.cjs');
  await writeFile(
    setup,
    `
    require('electron').app.once('browser-window-created', (_, win) => {
      win.webContents.once('did-finish-load', () => console.log('loaded'));
      process.stdin.once('data', () => {
        win.once('minimize', () => console.log('minimized'));
        win.minimize();
      });
    });
  `,
  );
  const child = spawn(
    createRequire(import.meta.url)('electron'),
    [
      '-r',
      setup,
      ...(process.platform === 'linux' ? ['--disable-setuid-sandbox'] : []),
      '--mute-audio',
      '--remote-debugging-port=0',
      '.desktop-build/app',
    ],
    {
      env: { ...process.env, KIT_DESKTOP_USER_DATA: profile, KIT_DESKTOP_CHECK_PORT: '5297' },
    },
  );
  const exited = once(child, 'exit');
  t.after(async () => {
    child.kill();
    await exited;
    await model.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 3 });
  });
  const [address] = await Promise.all([
    waitForLine(child.stderr, /DevTools listening on (ws:\S+)/),
    waitForLine(child.stdout, /^(loaded)$/),
  ]);
  const browser = await chromium.connectOverCDP(address, { noDefaults: true });
  const context = browser.contexts()[0]!;
  const page = context.pages()[0] ?? (await context.waitForEvent('page'));
  await page.getByTestId('start-settings').click();
  await page.evaluate(() => localStorage.setItem('den-kit:pod-started', '1'));
  await page.getByTestId('settings-ai').click();
  const region = page.getByRole('region', { name: 'Ollama' });
  await region.getByRole('button', { name: 'Turn on' }).click();
  await region.getByText('In use', { exact: false }).waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-card=bass]').click();
  await page.waitForFunction(
    () => window.__kit.llm?.ready && window.__kit.compile.value.is === 'ok',
  );
  await addPart(page);
  await page.keyboard.press('ControlOrMeta+KeyK');
  const prompt = page.getByTestId('ai-input');
  await prompt.fill('Add a square and title');
  await prompt.press('Enter');
  await page.waitForFunction(
    () => {
      const line = window.__kit.requests!.history.value.at(-1);
      return !!line && !line.live && line.status !== 'thinking';
    },
    undefined,
    { polling: 100, timeout: 20000 },
  );
  await page.waitForFunction(() => document.hidden, undefined, { polling: 100, timeout: 4000 });
  assert.equal(await page.locator('[data-look-host]').count(), 0);
  const history = await page.evaluate(() => window.__kit.requests!.history.value.at(-1)?.steps);
  assert.equal(history?.filter(step => step === 'looked at the screen (fine)').length, 2);
  assert.match(results[0]!, /^Applied 1 edit/);
  assert.match(results[1]!, /found nothing to fix/);
  assert.match(results[2]!, /^Applied 1 edit/);
  assert.match(results[3]!, /^OK/);
  assert.ok(picture?.startsWith('data:image/png;base64,'));
  const pixels = await page.evaluate(async url => {
    const image = new Image();
    image.src = url;
    await image.decode();
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    return [56, 152].map(x => Array.from(ctx.getImageData(x, 56, 1, 1).data));
  }, picture!);
  assert.deepEqual(pixels, [
    [0, 255, 0, 255],
    [255, 0, 0, 255],
  ]);
});
