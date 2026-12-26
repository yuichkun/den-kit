import type { DesktopInfo } from '../../desktop/page/api.ts';

export function nativeAPI(
  token: string,
  initial: DesktopInfo,
  commit: string | null = null,
): string {
  return `(() => {
    const fixture = window.__desktopTest = { info: ${JSON.stringify(initial)}, calls: [], captures: [], holdCapture: false, finishCapture: null, captureResult: null, opened: { file: null, refused: [] }, contents: async () => ({ is: 'unreadable' }) };
    window.denKitShell = {
      account: {
        webOrigin: 'https://page.test',
        openShare: async id => { fixture.calls.push('openShare:' + id); },
        state: async () => ({ signedIn: false, features: [] }),
        signIn: async () => {},
        signOut: async () => {},
        abort: async () => {},
        fetch: async () => ({ status: 401, headers: [], body: null }),
      },
      runtime: { token: ${JSON.stringify(token)}, build: ${JSON.stringify({ version: initial.version, commit })} },
      info: async () => structuredClone(fixture.info),
      discardCodeOnQuit: async () => confirm('Discard code that is not in the work?'),
      checkForUpdates: async () => {
        fixture.calls.push('checkForUpdates');
        fixture.info.update = { state: 'current' };
        return structuredClone(fixture.info);
      },
      installUpdate: async () => { fixture.calls.push('installUpdate'); },
      // The app's storage, work permissions and files from URLs, kept in the page here.
      storage: (() => {
        const records = new Map(), contents = new Map();
        return async r => {
          switch (r.op) {
            case 'read': return records.get(r.key) ?? null;
            case 'write': records.set(r.key, r.value); return;
            case 'remove': records.delete(r.key); return;
            case 'keys': return [...records.keys()].filter(k => k.startsWith(r.prefix));
            case 'readContent': return contents.get(r.hash) ?? null;
            case 'writeContent': contents.set(r.hash, r.bytes); return;
            case 'listContents': return [...contents.keys()];
            case 'removeContent': contents.delete(r.hash); return;
          }
        };
      })(),
      workPermissions: async () => {},
      // A test sets \`opened\` and dispatches den-kit:opened, as the main process does; \`contents\` answers a read.
      openedFiles: {
        news: async () => {
          const news = fixture.opened;
          fixture.opened = { file: null, refused: [] };
          return news;
        },
        read: async (id, maxBytes) => {
          fixture.calls.push('read:' + id);
          return fixture.contents(maxBytes);
        },
        done: async id => { fixture.calls.push('done:' + id); },
      },
      fetch: async () => { throw new Error('No network in this test.'); },
      capturePage: async rect => {
        fixture.captures.push(structuredClone(rect));
        const canvas = document.createElement('canvas');
        canvas.width = rect.width; canvas.height = rect.height;
        const context = canvas.getContext('2d');
        context.fillStyle = '#202830'; context.fillRect(0, 0, canvas.width, canvas.height);
        const image = canvas.toDataURL('image/png');
        if (fixture.holdCapture) return new Promise(resolve => { fixture.finishCapture = () => resolve(image); });
        return image;
      },
    };
  })();`;
}
