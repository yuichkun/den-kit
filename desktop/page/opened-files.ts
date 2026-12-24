// The host's OpenedFiles (src/host): the files the person opens with den-kit from their system. The main
// process takes one at a time and keeps its path (desktop/open-requests.ts); the page asks what is new when it
// starts to listen and at each signal, and says when it has finished with the file.
import type { OpenedFiles } from '../../src/host/index.ts';
import type { DesktopAPI } from './api.ts';

export function desktopOpenedFiles(
  shell: Pick<DesktopAPI, 'openedFiles'>,
  onSignal: (listener: () => void) => () => void,
): OpenedFiles {
  const { news, read, done } = shell.openedFiles;
  return {
    onOpen(listener) {
      const ask = async () => {
        const { file, refused } = await news();
        if (file)
          void listener
            .open({ name: file.name, read: maxBytes => read(file.id, maxBytes) })
            .finally(() => done(file.id));
        for (const name of refused) listener.refused(name);
      };
      const stop = onSignal(() => void ask());
      void ask();
      return stop;
    },
  };
}
