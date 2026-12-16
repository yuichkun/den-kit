// A video of den-kit's own tab for a recording (the PageVideo interface) in a browser: the browser asks the
// person to share this tab, and shows that it is shared.
import type { Absent, PageVideo } from '../src/host/index.ts';
import { absent } from '../src/host/part.ts';
import { canShareTab, ownTab } from './own-tab.ts';

export function pageVideo(): PageVideo | Absent {
  if (!canShareTab()) return absent();
  return {
    async start(size) {
      const tab = await ownTab({
        frameRate: 30,
        width: { max: size.width },
        height: { max: size.height },
      });
      switch (tab.is) {
        case 'shared':
          return tab.track;
        case 'declined':
          return { is: 'declined' };
        case 'other':
          return { is: 'refused', message: 'den-kit records only its own screen.' };
        case 'empty':
          return { is: 'error', message: 'The browser gave no picture of the screen.' };
        case 'error': {
          const why = tab.error instanceof Error ? tab.error.message : String(tab.error);
          return { is: 'error', message: `Could not record the screen: ${why}` };
        }
      }
    },
  };
}
