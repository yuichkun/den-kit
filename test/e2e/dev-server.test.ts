// Local tool data does not trigger a Vite page reload.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { kitRoot, openKit, startHarness, type Harness } from './harness.ts';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

describe('the development server', () => {
  it(
    'leaves the page as it is when a local tool writes a tsconfig.json in its home',
    { timeout: 120000 },
    async () => {
      const name = `e2e-${process.pid}-${Date.now()}`;
      const plugin = join(kitRoot, '.fixture-home', name);
      const probe = join(kitRoot, '.logs', name);
      const seen: string[] = [];
      const see = (_event: string, file: string) => seen.push(file);
      h.server.watcher.on('all', see);
      let probes = 0;
      /** Writes a file the server watches and waits until the server has seen it, and so what was written before it. */
      async function looked() {
        const file = join(probe, `${++probes}.txt`);
        writeFileSync(file, '');
        while (!seen.includes(file)) await sleep(50);
        await sleep(500);
      }
      try {
        const { page } = await openKit(h, { start: false });
        let reloads = 0;
        page.on('request', r => {
          if (r.isNavigationRequest() && r.frame() === page.mainFrame()) reloads++;
        });
        mkdirSync(probe, { recursive: true });
        await looked();
        // As a local tool does when it starts: a plugin's folder with a tsconfig.json, which it may write again.
        mkdirSync(plugin, { recursive: true });
        writeFileSync(join(plugin, 'tsconfig.json'), '{}');
        await looked();
        writeFileSync(join(plugin, 'tsconfig.json'), '{ "compilerOptions": {} }');
        await looked();
        assert.deepEqual(
          { seen: seen.filter(file => file.startsWith(plugin)), reloads },
          { seen: [], reloads: 0 },
        );
      } finally {
        h.server.watcher.off('all', see);
        rmSync(plugin, { recursive: true, force: true });
        rmSync(probe, { recursive: true, force: true });
      }
    },
  );
});
