// Only the trusted page may send an account request. Link its cancellation to
// the main process request without passing Request or AbortSignal over IPC.
import type { AccountSession } from '../src/host/index.ts';
import type { AccountRequest, AccountResponse } from './page/api.ts';

export function accountRequests(account: AccountSession) {
  const pending = new Map<string, AbortController>();
  return {
    abort(id: unknown) {
      if (typeof id === 'string') pending.get(id)?.abort();
    },
    async fetch(value: unknown): Promise<AccountResponse> {
      const request = value as AccountRequest;
      if (
        typeof request?.id !== 'string' ||
        pending.has(request.id) ||
        typeof request.path !== 'string' ||
        typeof request.method !== 'string' ||
        !Array.isArray(request.headers) ||
        !(request.body === null || request.body instanceof Uint8Array)
      )
        throw Error('Invalid account request.');
      const controller = new AbortController();
      pending.set(request.id, controller);
      try {
        const response = await account.fetch(request.path, {
          method: request.method,
          headers: new Headers(request.headers),
          body: request.body,
          signal: controller.signal,
        });
        const headers = new Headers(response.headers);
        headers.delete('set-cookie');
        headers.delete('authorization');
        return {
          status: response.status,
          statusText: response.statusText,
          headers: [...headers],
          body: response.body ? new Uint8Array(await response.arrayBuffer()) : null,
        };
      } catch {
        throw Error('Account request failed.');
      } finally {
        pending.delete(request.id);
      }
    },
  };
}
