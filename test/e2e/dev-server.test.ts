// The development server (`vp run dev`; the harness serves the same Vite config) and two folders in the repository:
// Codex's home, .codex-home, which holds the developer's ChatGPT sign-in, and .logs. What Codex writes in its home,
// tsconfig.json files among it, leaves the open page as it is; the server serves neither folder; and no other origin,
// such as a work's, reads what the server serves.
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { resolveConfig } from 'vite';
import { kitRoot, openKit, startHarness, type Harness } from './harness.ts';

/** A work's origin in the development host (dev/sandbox.ts), where its code parts run. */
const WORK = 'http://work-a.localhost:5181';

let h: Harness;
before(async () => {
  h = await startHarness({ bridge: false });
});
after(async () => {
  await h?.close();
});

describe('the development server', () => {
  it(
    'leaves the page as it is when Codex writes a tsconfig.json in its home',
    { timeout: 120000 },
    async () => {
      const name = `e2e-${process.pid}-${Date.now()}`;
      // Only these two folders are made and removed: .codex-home may hold a developer's Codex sign-in.
      const plugin = join(kitRoot, '.codex-home', name);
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
        // As Codex does when it starts: a plugin's folder with a tsconfig.json, which it may write again.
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

  it("does not serve Codex's sign-in folder or the logs", async () => {
    const name = `e2e-${process.pid}-${Date.now()}`;
    const secret = `e2e-secret-${name}`;
    // Only these two folders are made and removed: .codex-home may hold a developer's Codex sign-in.
    const folders = ['.codex-home', '.logs'].map(folder => `/${folder}/${name}`);
    try {
      const answers = [];
      for (const folder of folders) {
        const path = `${folder}/auth.json`;
        const file = join(kitRoot, path);
        mkdirSync(join(kitRoot, folder), { recursive: true });
        writeFileSync(file, JSON.stringify({ tokens: { access_token: secret } }));
        // As a file, as a module, and by its place on the disk.
        for (const url of [path, `${path}?import`, `/@fs${pathToFileURL(file).pathname}`]) {
          const r = await fetch(new URL(url, h.url), { headers: { origin: WORK } });
          answers.push({
            url,
            refused: r.status === 403 || r.status === 404,
            cors: r.headers.get('access-control-allow-origin'),
            contents: (await r.text()).includes(secret),
          });
        }
      }
      assert.deepEqual(
        answers,
        answers.map(({ url }) => ({ url, refused: true, cors: null, contents: false })),
      );
    } finally {
      for (const folder of folders) rmSync(join(kitRoot, folder), { recursive: true, force: true });
    }
  });

  it("lets no other origin, such as a work's, read what it serves", async () => {
    const r = await fetch(new URL('/dev/page.ts', h.url), { headers: { origin: WORK } });
    assert.deepEqual(
      { status: r.status, cors: r.headers.get('access-control-allow-origin') },
      { status: 200, cors: null },
    );
  });

  it('refuses at least the files Vite refuses by default', async () => {
    const vite = await resolveConfig(
      { configFile: false, envDir: false, logLevel: 'silent' },
      'serve',
    );
    const deny = h.server.config.server.fs.deny;
    assert.deepEqual(
      vite.server.fs.deny.filter(pattern => !deny.includes(pattern)),
      [],
    );
  });
});
