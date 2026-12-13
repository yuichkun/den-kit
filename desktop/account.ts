// The main process owns the account. Keep the device and session sealed separately
// so signing out can discard the session without opening the device record.
import { createHash, randomBytes } from 'node:crypto';
import { join } from 'node:path';
import type { SafeStorage } from 'electron';
import { accountState, accountUrl } from '../account.ts';
import type { AccountSession } from '../src/host/index.ts';
import { browserCallback } from './account-callback.ts';
import { readState, writeState } from './state.ts';

interface Services {
  api: string;
  directory: string;
  safeStorage: Pick<
    SafeStorage,
    | 'isAsyncEncryptionAvailable'
    | 'getSelectedStorageBackend'
    | 'encryptStringAsync'
    | 'decryptStringAsync'
  >;
  openExternal(url: string): Promise<void>;
}
interface Sealed {
  device?: string;
  token?: string;
}
const hex = /^[0-9a-f]{64}$/i;
const deviceId = /^d_[0-9a-f]{32}$/i;

async function authorize(
  { api, openExternal }: Services,
  device: string | undefined,
  signal: AbortSignal,
) {
  const verifier = randomBytes(32).toString('base64url');
  const state = randomBytes(16).toString('base64url');
  const { code, redirect } = await browserCallback(
    uri => {
      const url = new URL('/auth/authorize', api);
      url.search = new URLSearchParams({
        client_id: 'den-kit',
        response_type: 'code',
        redirect_uri: uri,
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        code_challenge_method: 'S256',
        state,
      }).toString();
      return url.href;
    },
    openExternal,
    state,
    signal,
  );
  if (!hex.test(code)) throw Error('Invalid authorization code.');
  const response = await fetch(new URL('/auth/token', api), {
    method: 'POST',
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: 'den-kit',
      code,
      code_verifier: verifier,
      redirect_uri: redirect,
      ...(device ? { device_id: device } : {}),
    }),
  });
  if (!response.ok) throw Error('Authorization failed.');
  const { access_token: token, device_id: id, token_type } = await response.json();
  if (
    token_type !== 'Bearer' ||
    typeof token !== 'string' ||
    !hex.test(token) ||
    typeof id !== 'string' ||
    !deviceId.test(id)
  )
    throw Error('Invalid session.');
  return { token, device: id };
}

export function createAccount(services: Services): AccountSession {
  const { api, directory, safeStorage } = services;
  const file = join(directory, `account-${encodeURIComponent(api)}.json`);
  let pending: AbortController | undefined;

  const read = () => readState<Sealed>(file, () => ({}), 'Could not read the account.');
  async function checkStorage() {
    if (
      !(await safeStorage.isAsyncEncryptionAvailable()) ||
      (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
    )
      throw Error('Secure storage is unavailable.');
  }
  async function seal(value: string) {
    return (await safeStorage.encryptStringAsync(JSON.stringify({ api, value }))).toString(
      'base64',
    );
  }
  async function open(record: string, format: RegExp): Promise<string> {
    try {
      const { result } = await safeStorage.decryptStringAsync(Buffer.from(record, 'base64'));
      const data = JSON.parse(result);
      if (data.api === api && typeof data.value === 'string' && format.test(data.value))
        return data.value;
    } catch {
      // A vault or parse error can include the value that failed.
    }
    throw Error('Could not open the saved account.');
  }

  function forget({ token, device }: Sealed) {
    // A late reply from an earlier session cannot sign a new one out.
    if (token && read().token === token) writeState(file, { device });
  }

  async function request(url: URL, current: Sealed, init?: RequestInit) {
    const headers = new Headers(init?.headers);
    for (const name of ['authorization', 'cookie', 'host', 'proxy-authorization'])
      headers.delete(name);
    if (current.token) {
      await checkStorage();
      headers.set('authorization', 'Bearer ' + (await open(current.token, hex)));
    }
    const response = await fetch(url, { ...init, headers, redirect: 'error' });
    if (response.status === 401) forget(current);
    return response;
  }

  return {
    async state() {
      const current = read();
      if (!current.token) return { signedIn: false, features: [] };
      return accountState(
        await request(accountUrl(api, '/v1/me'), current, { signal: AbortSignal.timeout(15000) }),
      );
    },
    async signIn() {
      if (pending) throw Error('Sign-in is already in progress.');
      const controller = (pending = new AbortController());
      const { signal } = controller;
      try {
        await checkStorage();
        const { device } = read();
        const id = device && (await open(device, deviceId));
        const session = await authorize(services, id, signal);
        const record = { device: await seal(session.device), token: await seal(session.token) };
        if (!signal.aborted) writeState(file, record);
      } catch {
        if (!signal.aborted) throw Error('Could not sign in. Try again.');
      } finally {
        if (pending === controller) pending = undefined;
      }
    },
    async signOut() {
      pending?.abort();
      pending = undefined;
      const current = read();
      if (!current.token) return;
      const response = await request(new URL('/auth/sign-out', api), current, {
        method: 'POST',
        signal: AbortSignal.timeout(15000),
      });
      if (response.status === 204) forget(current);
      else if (response.status !== 401) throw Error('Could not sign out. Try again.');
    },
    async fetch(path, init) {
      return request(accountUrl(api, path), read(), init);
    },
  };
}
