// A work file the person opens with den-kit from their system (src/host, OpenedFiles). When it would replace a
// work, den-kit asks first (OpenDialog.vue), and nothing is read before the person says yes. Then the file goes
// through the same import as one chosen with Patch → Import….
import { shallowRef } from 'vue';
import type { OpenedFile, OpenedFiles } from '../host/index.ts';
import type { KitSession } from './session.ts';

type Opening =
  | { readonly is: 'none' }
  | { readonly is: 'asking'; readonly name: string; answer(open: boolean): void }
  | { readonly is: 'opening' };

export function openedFiles(
  session: KitSession,
  shell: {
    /** Whether there is a work for the file to replace. */
    replaces(): boolean;
    /** Imports the file, and shows what came of it. */
    open(file: OpenedFile): Promise<void>;
  },
) {
  const state = shallowRef<Opening>({ is: 'none' });
  const listener: Parameters<OpenedFiles['onOpen']>[0] = {
    async open(file) {
      // Another file is being imported from the Patch menu.
      if (session.importing.value) return listener.refused(file.name);
      try {
        if (
          shell.replaces() &&
          !(await new Promise<boolean>(answer => {
            state.value = { is: 'asking', name: file.name, answer };
          }))
        )
          return;
        state.value = { is: 'opening' };
        await shell.open(file);
      } finally {
        state.value = { is: 'none' };
      }
    },
    refused(name) {
      session.toast('warn', `${name} wasn’t opened. Please try again.`);
    },
  };
  return { state, listener };
}
