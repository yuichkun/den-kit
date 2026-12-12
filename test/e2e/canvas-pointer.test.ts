// Mouse input on a playing plugin with a slow canvas and a real worker.
import assert from 'node:assert/strict';
import { after, before, it } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import type { Page } from 'playwright';
import { openKit, startHarness, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

async function showCanvas(page: Page, code: string) {
  await page.getByTestId('start-screen').locator('[data-card=bass]').click();
  await page.getByTestId('view-plugin').click();
  await page.getByTestId('plugin-edit').click();
  await page.getByTestId('plugin-add').click();
  await page.keyboard.type('canvas');
  await page.locator('[data-insert=canvas].current').click();
  await page.locator('[data-element=canvas1] canvas').waitFor();
  await page.keyboard.press('Enter');
  await page.getByTestId('canvas-source').fill(code);
  await page.getByTestId('canvas-apply').click();
  await page.keyboard.press('Escape');
  await page.getByTestId('plugin-play').click();
  const canvas = page.locator('[data-element=canvas1] .canvas-box.live');
  await canvas.and(page.locator('[data-canvas-state=drawn]')).waitFor();
  return canvas;
}

const spend = `function spend(ms) {
    const end = performance.now() + ms;
    while (performance.now() < end) {}
  }`;
const scope = `
  ${spend}
  export default {
    draw(ctx, f) {
      spend(900);
      ctx.fillStyle = f.color('bg');
      ctx.fillRect(0, 0, f.w, f.h);
      ctx.strokeStyle = f.color('accent');
      ctx.beginPath();
      for (let x = 0; x < f.w; x++) {
        const y = f.h / 2 + Math.sin(x / 12) * f.h / 4;
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.fillStyle = f.color('fg');
      ctx.fillRect(f.state.x ?? 0, 0, 2, f.h);
      if (f.state.x > 0.85 * f.w) f.cursor('crosshair');
      console.info('scope drawn');
    },
    pointer(e, f) {
      spend(30);
      f.state.x = e.x;
      console.info('scope input ' + JSON.stringify({ type: e.type, x: e.x / f.w, y: e.y / f.h, dx: e.dx / f.w, dy: e.dy / f.h }));
    },
  };`;

it('keeps drawing during sustained mouse movement and delivers the final position and every press', async () => {
  const { page } = await openKit(h, { startScreen: true, start: false });
  try {
    const events: { type: string; x: number; y: number; dx: number; dy: number }[] = [];
    let frames = 0;
    page.on('console', msg => {
      const line = msg.text();
      if (line === 'scope drawn') frames++;
      if (line.startsWith('scope input '))
        events.push(JSON.parse(line.slice('scope input '.length)));
    });
    const canvas = await showCanvas(page, scope);
    const box = (await canvas.boundingBox())!;
    const firstFrame = frames;
    await canvas.evaluate(el => {
      el.addEventListener('pointermove', event => {
        const e = event as PointerEvent;
        el.setAttribute('data-moves', String(Number(el.getAttribute('data-moves')) + 1));
        const r = el.getBoundingClientRect();
        el.setAttribute('data-local-x', String((e.clientX - r.left) / r.width));
        el.setAttribute('data-local-y', String((e.clientY - r.top) / r.height));
      });
    });
    const start = performance.now();
    for (let i = 0; i < 120; i++) {
      await delay(Math.max(0, start + (i * 1000) / 30 - performance.now()));
      const x = i === 119 ? 0.9 : 0.1 + (0.65 * i) / 118;
      const y = 0.3 + (0.4 * i) / 119;
      await page.mouse.move(box.x + box.width * x, box.y + box.height * y);
      if (i === 15 || i === 70) await page.mouse.down();
      if (i === 45 || i === 90) await page.mouse.up();
    }
    const surface = page.locator('[data-element=canvas1] [data-canvas-state]');
    assert.equal(
      await surface.getAttribute('data-canvas-state'),
      'drawn',
      await surface.innerText(),
    );
    const received = Number(await surface.getAttribute('data-moves'));
    const x = Number(await surface.getAttribute('data-local-x'));
    const y = Number(await surface.getAttribute('data-local-y'));
    await canvas.and(page.locator('[style*="crosshair"]')).waitFor({ timeout: 5000 });
    const moves = events.filter(e => e.type === 'move');
    assert.ok(received >= 100, `page received ${received} moves`);
    assert.ok(
      moves.length > 0 && moves.length < received,
      `worker handled ${moves.length} of ${received} moves`,
    );
    assert.ok(Math.abs(moves.at(-1)!.x - x) < 1e-6);
    assert.ok(Math.abs(moves.at(-1)!.y - y) < 1e-6);
    assert.deepEqual(
      events.filter(e => e.type !== 'move').map(e => e.type),
      ['down', 'up', 'down', 'up'],
    );
    for (const [i, e] of events.entries()) {
      if (i === 0 || e.type !== 'move') continue;
      const prev = events[i - 1]!;
      assert.ok(Math.abs(e.dx - (e.x - prev.x)) < 1e-6);
      assert.ok(Math.abs(e.dy - (e.y - prev.y)) < 1e-6);
    }
    assert.ok(frames - firstFrame >= 3);
  } finally {
    await page.close();
  }
});

it('combines a short burst of moves while a press is being handled', async () => {
  const { page } = await openKit(h, { startScreen: true, start: false });
  try {
    const canvas = await showCanvas(
      page,
      `
      ${spend}
      export default {
        draw() {},
        pointer(e, f) {
          if (e.type === 'down') spend(700);
          if (e.type === 'move' && f.pointer.down) console.info('drag move');
          if (e.type === 'up') f.cursor('grab');
        },
      };`,
    );
    let handled = 0;
    page.on('console', msg => {
      if (msg.text() === 'drag move') handled++;
    });
    // Play changes the toolbar height. Wait for the canvas to settle under the pointer.
    await canvas.hover({ position: { x: 10, y: 10 } });
    const box = (await canvas.boundingBox())!;
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 10 });
    await page.mouse.up();
    await canvas.and(page.locator('[style*="grab"]')).waitFor();
    assert.ok(handled > 0 && handled < 10, `worker handled ${handled} moves`);
  } finally {
    await page.close();
  }
});

it('gives a frame its full time after a slow press finishes', async () => {
  const { page } = await openKit(h, { startScreen: true, start: false });
  try {
    const canvas = await showCanvas(
      page,
      `
      ${spend}
      export default {
        pointer(e, f) {
          if (e.type !== 'down') return;
          spend(900);
          f.state.pressed = true;
        },
        draw(ctx, f) {
          if (!f.state.pressed) return;
          spend(900);
          f.cursor('crosshair');
          f.state.pressed = false;
        },
      };`,
    );
    await canvas.click();
    await canvas.and(page.locator('[style*="crosshair"]')).waitFor({ timeout: 4000 });
    assert.equal(await canvas.getAttribute('data-canvas-state'), 'drawn');
  } finally {
    await page.close();
  }
});

it('stops a stuck pointer handler even when the mouse keeps moving', async () => {
  const { page } = await openKit(h, { startScreen: true, start: false });
  try {
    const canvas = await showCanvas(
      page,
      'export default { draw() {}, pointer() { while (true) {} } };',
    );
    const box = (await canvas.boundingBox())!;
    const started = performance.now();
    const error = page.locator('[data-element=canvas1]').getByTestId('canvas-error');
    for (let i = 0; i < 60 && !(await error.isVisible()); i++) {
      await page.mouse.move(box.x + box.width / 2 + (i % 5), box.y + box.height / 2);
      await delay(50);
    }
    await error.waitFor({ timeout: 1000 });
    assert.match(await error.innerText(), /1\.5 s/);
    const elapsed = performance.now() - started;
    assert.ok(elapsed >= 1450 && elapsed < 3000, `stopped after ${elapsed} ms`);
  } finally {
    await page.close();
  }
});
