// Snapshot the test file server once. Frame requests use the same content-addressed
// build as the desktop editor, with no fallback to the file server.
import { createHash } from 'node:crypto';
import type { SandboxWork } from '../../sandbox/desktop.ts';

export async function fixtureBuild(read: (name: string) => Promise<Response>) {
  const build: NonNullable<SandboxWork['build']> = {};
  const contents = new Map<string, Uint8Array>();
  for (const name of ['part.html', 'part.js', 'worker.js']) {
    const response = await read(name);
    const type = response.headers.get('content-type');
    if (!response.ok || !type)
      throw new Error(`Missing fixture file: ${name} (${response.status})`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    const hash = createHash('sha256').update(bytes).digest('hex');
    contents.set(hash, bytes);
    build[name] = { hash, type };
  }
  return { build, content: (hash: string) => contents.get(hash) ?? null };
}
