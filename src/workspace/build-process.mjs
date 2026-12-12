// This file runs inside the work's pod, alongside its installed Vite package.
// Only the editor requests builds. Publishing by rename gives the editor one
// complete result per request, including when a build fails.
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { build } from 'vite';
const control = process.argv[2];
const out = join(control, 'dist');
await mkdir(control, { recursive: true });
console.log('Project builder ready.');
let last = '';
for (;;) {
  const id = await readFile(join(control, 'request'), 'utf8').catch(() => '');
  if (!id || id === last) {
    await delay(40);
    continue;
  }
  last = id;
  try {
    await build({
      base: './',
      build: { outDir: out, emptyOutDir: true, target: 'es2022' },
      logLevel: 'warn',
    });
    const files = Object.create(null);
    let size = 0;
    async function collect(dir) {
      for (const entry of await readdir(join(out, dir), { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) await collect(path);
        else if (entry.isFile()) {
          const bytes = await readFile(join(out, path));
          size += bytes.length;
          if (size > 32 * 1024 * 1024 || Object.keys(files).length >= 1024)
            throw Error('The project build is too large.');
          files[path] = bytes.toString('base64');
        }
      }
    }
    await collect('');
    await writeFile(join(control, 'files'), JSON.stringify(files));
    await writeFile(join(control, 'next'), JSON.stringify({ id }));
  } catch (error) {
    await writeFile(join(control, 'next'), JSON.stringify({ id, error: String(error) }));
  }
  await rename(join(control, 'next'), join(control, 'done'));
}
