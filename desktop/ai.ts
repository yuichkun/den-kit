import { safeStorage, shell, type BrowserWindow } from 'electron';
import { join } from 'node:path';
import { RuntimeHost } from '../bridge/pi/host.ts';
import { listModels } from '../bridge/pi/providers.ts';
import { readRoutes, writeState } from './ai-store.ts';
import { requestKey } from './key-window.ts';
import { workerEngine } from './ai-process.ts';

export function desktopAI(root: string, data: string, parent: () => BrowserWindow | null) {
  const directory = join(data, 'ai');
  const path = join(directory, 'connections.json');
  async function vault() {
    if (
      !(await safeStorage.isAsyncEncryptionAvailable()) ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
    )
      throw Error('Secure storage is unavailable.');
  }
  const runtime: RuntimeHost = new RuntimeHost({
    initial: readRoutes(path),
    engine: () => workerEngine(root, join(directory, 'conversations'), () => runtime.crashed()),
    save: state => writeState(path, state),
    enable: async (id, signal) => {
      if (id === 'plan') throw Error('Sign-in is unavailable.');
      if (id === 'ollama') return { catalog: await listModels(id, undefined, signal) };
      await vault();
      const key = await requestKey(
        root,
        parent(),
        id === 'anthropic' ? 'Anthropic' : 'OpenAI',
        signal,
      );
      if (!key || signal.aborted) return null;
      const catalog = await listModels(id, key, signal);
      const sealed = (await safeStorage.encryptStringAsync(key)).toString('base64');
      return { sealed, catalog };
    },
    secret: async (id, way) => {
      if (id === 'ollama') return undefined;
      if (!way.sealed) throw Error('This connection needs authorization.');
      await vault();
      return (await safeStorage.decryptStringAsync(Buffer.from(way.sealed, 'base64'))).result;
    },
    usage: () => shell.openExternal('https://chatgpt.com/settings/usage'),
  });
  return runtime;
}
