// The fixed files for the work origins in the browser and desktop builds and in development.
import { build } from 'esbuild';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { BOOT_PATH, BOOT_SCRIPT } from '../sandbox/paths.ts';

export async function buildWorkFiles(): Promise<Record<string, Uint8Array<ArrayBuffer>>> {
  const { outputFiles } = await build({
    absWorkingDir: fileURLToPath(new URL('../sandbox/', import.meta.url)),
    entryPoints: ['boot.ts', 'worker.ts'],
    outdir: 'work-origin',
    bundle: true,
    platform: 'browser',
    format: 'iife',
    target: 'es2022',
    write: false,
  });
  const files: Record<string, Uint8Array<ArrayBuffer>> = {
    [BOOT_PATH.slice(1)]: new TextEncoder().encode(
      `<!doctype html><meta charset="utf-8"><script defer src="${BOOT_SCRIPT}"></script>`,
    ),
  };
  for (const file of outputFiles) files[basename(file.path)] = new Uint8Array(file.contents);
  return files;
}
