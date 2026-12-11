import { dialog, safeStorage, shell, type BrowserWindow } from 'electron';
import { join } from 'node:path';
import { RuntimeHost, emptyRoutes } from '../bridge/pi/host.ts';
import { listModels } from '../bridge/pi/providers.ts';
import { readRoutes, readState, writeState } from './ai-store.ts';
import { PlanAccounts, newRegistrations, type PlanRegistrations } from './plan-auth.ts';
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
  const accountsPath = join(directory, 'accounts.json');
  const saveAccounts = async (state: PlanRegistrations) => {
    await vault();
    writeState(
      accountsPath,
      (await safeStorage.encryptStringAsync(JSON.stringify(state))).toString('base64'),
    );
  };
  const accounts = new PlanAccounts({
    read: async () => {
      await vault();
      const saved = readState<string | null>(accountsPath, () => null);
      if (saved)
        return JSON.parse(
          (await safeStorage.decryptStringAsync(Buffer.from(saved, 'base64'))).result,
        );
      const fresh = newRegistrations();
      await saveAccounts(fresh);
      return fresh;
    },
    save: saveAccounts,
    choose: async profiles => {
      const buttons = [...profiles.map(p => p.label), 'Add a ChatGPT account', 'Cancel'];
      const choice = await dialog.showMessageBox({
        type: 'info',
        title: 'Connect ChatGPT',
        message: 'Use your ChatGPT plan in den-kit',
        detail:
          'When you send a request, your instructions and the work you share are sent to OpenAI. Eligible requests use your ChatGPT plan. You can manage usage in ChatGPT settings.',
        buttons,
        defaultId: 0,
        cancelId: buttons.length - 1,
      });
      return (
        profiles[choice.response]?.client ?? (choice.response === profiles.length ? 'new' : null)
      );
    },
    browser: url => shell.openExternal(url),
    welcome: async () => {
      await dialog.showMessageBox({
        type: 'info',
        message: 'You’re using your ChatGPT plan',
        detail: 'Eligible requests use your plan. You can manage usage in ChatGPT settings.',
        buttons: ['Got it'],
      });
    },
  });
  let readable = true;
  const load = () => {
    try {
      const current = readRoutes(path);
      readable = true;
      return current;
    } catch {
      readable = false;
      return emptyRoutes();
    }
  };
  const runtime: RuntimeHost = new RuntimeHost({
    initial: load(),
    reload: async () => load(),
    engine: () => workerEngine(root, join(directory, 'conversations'), () => runtime.crashed()),
    save: state => {
      if (!readable) throw Error('Saved AI connections could not be read.');
      writeState(path, state);
    },
    enable: async (id, signal) => {
      if (id === 'plan') {
        const result = await accounts.connect(signal, token =>
          listModels(id, token, signal).then(catalog => {
            if (!catalog.length) throw Error('No compatible models available.');
            return catalog;
          }),
        );
        return result ? { catalog: result.verified, accountLabel: result.label } : null;
      }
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
      if (id === 'plan') return accounts.access();
      if (!way.sealed) throw Error('This connection needs authorization.');
      await vault();
      return (await safeStorage.decryptStringAsync(Buffer.from(way.sealed, 'base64'))).result;
    },
    remove: async id => {
      if (id === 'plan') await accounts.remove();
    },
    usage: () => shell.openExternal('https://chatgpt.com/settings/usage'),
  });
  return runtime;
}
