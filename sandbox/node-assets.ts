import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdtemp, open, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { AssetStorage } from './asset-storage.ts';

/** Binary bodies stay on a private temporary disk in the local development host. */
export function nodeAssets(): AssetStorage & { close(): Promise<void> } {
  let directory: Promise<string> | undefined;
  return {
    async put(bytes) {
      directory ??= mkdtemp(join(tmpdir(), 'den-kit-served-assets-'));
      const path = join(await directory, randomUUID());
      const remove = () => rm(path, { force: true });
      try {
        await pipeline(
          Readable.fromWeb(bytes as import('node:stream/web').ReadableStream<Uint8Array>),
          createWriteStream(path, { flags: 'wx', mode: 0o600 }),
        );
      } catch (error) {
        await remove();
        throw error;
      }
      return {
        body: async () =>
          Readable.toWeb((await open(path)).createReadStream()) as ReadableStream<Uint8Array>,
        remove,
      };
    },
    async close() {
      if (directory) await rm(await directory, { recursive: true, force: true });
    },
  };
}
