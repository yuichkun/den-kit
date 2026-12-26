import { dialog, safeStorage, shell, type BrowserWindow } from 'electron';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { RuntimeHost, emptyRoutes } from '../bridge/pi/host.ts';
import { listModels } from '../bridge/pi/providers.ts';
import { conversationAccess, readRoutes, readState, writeState } from './ai-store.ts';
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
      if (!saved) {
        const fresh = newRegistrations();
        await saveAccounts(fresh);
        return fresh;
      }
      let result: string;
      try {
        result = (await safeStorage.decryptStringAsync(Buffer.from(saved, 'base64'))).result;
      } catch (error) {
        // Electron reports temporary failures separately. Keep the unreadable
        // file until a verified sign-in replaces it.
        if (
          error instanceof Error &&
          error.message ===
            'Error while decrypting the ciphertext provided to safeStorage.decryptStringAsync.'
        )
          return newRegistrations();
        throw Error('Could not open the saved ChatGPT sign-in.');
      }
      try {
        return JSON.parse(result);
      } catch {
        // A different key can also produce unreadable text.
        return newRegistrations();
      }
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
    ...conversationAccess(join(directory, 'conversations'), async destination => {
      const { response } = await dialog.showMessageBox({
        type: 'question',
        title: 'Conversation history',
        message: `Send this request to ${destination}?`,
        detail:
          'This conversation was saved with a different or unknown connection. Start a new conversation to send only your new request and current work context. Sharing also sends earlier messages and tool results.',
        buttons: ['Start new conversation', 'Share conversation', 'Cancel'],
        defaultId: 0,
        cancelId: 2,
      });
      return response === 0 ? 'new' : response === 1 ? 'continue' : 'cancel';
    }),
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
        return result
          ? { catalog: result.verified, accountLabel: result.accountLabel, owner: result.owner }
          : null;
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
      return { sealed, catalog, owner: randomUUID() };
    },
    secret: async (id, way) => {
      if (id === 'ollama') return undefined;
      if (id === 'plan') return accounts.access(way);
      if (!way.sealed)
        throw Object.assign(Error('This connection needs authorization.'), { code: 'auth' });
      await vault();
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(way.sealed, 'base64'));
      if (!result)
        throw Object.assign(Error('This connection needs authorization.'), { code: 'auth' });
      return result;
    },
    remove: async (id, way) => {
      if (id === 'plan') await accounts.remove(way);
    },
    models: (id, credential, signal) => listModels(id, credential, signal),
    usage: () => shell.openExternal('https://chatgpt.com/settings/usage'),
  });
  void runtime.refreshModels();
  return runtime;
}
