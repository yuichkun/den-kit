// Canvas diagnostics through the code editor, the plugin and the AI's screen check.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { instrumentSession } from '../fakes/instrument-session.ts';
import { openKit, startHarness, waitCompiled, type Harness } from './harness.ts';

let h: Harness;
let fixture: Awaited<ReturnType<typeof instrumentSession>>;
before(async () => {
  fixture = await instrumentSession();
  h = await startHarness({ runtime: fixture.host });
});
after(async () => {
  await h?.close();
  await fixture?.close();
});

async function editCanvas() {
  const { page, errors } = await openKit(h);
  await waitCompiled(page);
  await page.keyboard.press('Control+Alt+KeyE');
  await page.getByTestId('plugin-view').waitFor();
  await page.keyboard.press('Control+KeyE');
  await page.locator('[data-testid=plugin-edit].active').waitFor();
  await page.keyboard.press('Shift+Space');
  await page.getByTestId('insert-menu').waitFor();
  await page.keyboard.type('canvas');
  await page.locator('[data-testid=insert-menu] .item.current[data-insert=canvas]').waitFor();
  await page.keyboard.press('Enter');
  await page.locator('[data-element=canvas1] canvas').waitFor();
  await page.keyboard.press('Enter');
  const source = page.getByTestId('canvas-source');
  await source.waitFor();
  return { page, errors, source };
}

const broken = 'export default function draw(ctx) {\n  ctx.fillRect(0, 0, 24, ;\n}';
const tokenError = "Loading: Unexpected token ';' (line 2)";

for (const [name, code, message] of [
  ['a missing argument', broken, tokenError],
  [
    'a type annotation',
    '// Draw a square.\n\nexport default (ctx: any) => {};',
    "Loading: Unexpected token ':' (line 3)",
  ],
] as const) {
  it(`shows the line of ${name} in the draft and on the plugin`, async () => {
    const { page, errors, source } = await editCanvas();
    try {
      await source.fill(code);
      const status = page.getByTestId('canvas-status');
      await status.waitFor();
      assert.equal(await status.innerText(), message);
      await page.getByTestId('canvas-apply').click();
      await page.keyboard.press('Escape');
      const plugin = page.getByTestId('plugin-view');
      assert.equal(await plugin.getByTestId('canvas-error').innerText(), message);
      assert.equal(
        await plugin.locator('[data-canvas-error]').getAttribute('data-canvas-error'),
        message,
      );
      assert.deepEqual(errors, []);
    } finally {
      await page.close();
    }
  });
}

it('reports the same syntax error through kit_look', async () => {
  const { page, source } = await editCanvas();
  try {
    await source.fill(broken);
    await page.getByTestId('canvas-apply').click();
    await page.keyboard.press('Escape');
    const visible = await page.getByTestId('plugin-view').getByTestId('canvas-error').innerText();
    await page.waitForFunction(() => (window as any).__kit.llm.ready);
    await page.keyboard.press('Control+k');
    await page.keyboard.type('what do you see?');
    await page.keyboard.press('Shift+Enter');
    await page.waitForFunction(
      () => {
        const reply = (window as any).__kit.requests.history.value.at(-1);
        return reply?.text === 'what do you see?' && !reply.live && reply.status !== 'thinking';
      },
      null,
      { timeout: 60000 },
    );
    const look = fixture.looks.at(-1);
    assert.ok(look?.text.includes(visible), look?.text);
    assert.equal(visible, tokenError);
  } finally {
    await page.close();
  }
});

it('keeps native load and draw errors and draws again after correction', async () => {
  const { page, source, errors } = await editCanvas();
  try {
    const status = page.getByTestId('canvas-status');
    for (const [code, message] of [
      [
        'export default 42;',
        'Loading: export default must be draw(ctx, f) or { setup, draw, pointer }',
      ],
      [
        '\nthrow new Error("Cannot start");\nexport default () => {};',
        'Loading: Cannot start (line 2)',
      ],
      [
        'export default () => {\n\n  throw new Error("Cannot draw");\n};',
        'Drawing: Cannot draw (line 3)',
      ],
    ] as const) {
      await source.fill(code);
      await status.filter({ hasText: message }).waitFor();
      assert.equal(await status.innerText(), message);
    }
    await source.fill('export default ctx => ctx.fillRect(0, 0, 24, 24);');
    await status.waitFor({ state: 'detached' });
    await page.getByTestId('canvas-editor').locator('[data-canvas-state=drawn]').waitFor();
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
  }
});
