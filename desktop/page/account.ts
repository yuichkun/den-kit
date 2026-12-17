// The page's half of account IPC. Let Request encode bodies such as forms and blobs
// and supply their content type before sending bytes through the preload bridge.
import type { Account } from '../../src/host/index.ts';
import { shareUrl } from '../../src/host/share.ts';
import type { DesktopAPI } from './api.ts';

export function desktopAccount(api: NonNullable<DesktopAPI['account']>): Account {
  return {
    state: () => api.state(),
    signIn: () => api.signIn(),
    signOut: () => api.signOut(),
    shareUrl: id => shareUrl(api.webOrigin, id),
    openShare: id => api.openShare(id),
    async fetch(path, init) {
      const request = new Request(location.href, init);
      request.signal.throwIfAborted();
      const body = request.body ? new Uint8Array(await request.arrayBuffer()) : null;
      request.signal.throwIfAborted();
      const id = crypto.randomUUID();
      const abort = () => void api.abort(id);
      request.signal.addEventListener('abort', abort, { once: true });
      try {
        const response = await api.fetch({
          id,
          path,
          method: request.method,
          headers: [...request.headers],
          body,
        });
        return new Response(response.body, response);
      } catch (error) {
        request.signal.throwIfAborted();
        throw error;
      } finally {
        request.signal.removeEventListener('abort', abort);
      }
    },
  };
}
